import { getTinyFishApiKey } from "../config/env.js";
import { validateOutboundUrl } from "../utils/ssrf.js";

export class TinyFishError extends Error {
  constructor(message: string, public status?: number, public code?: string) {
    super(message);
    this.name = "TinyFishError";
  }
}

export class TinyFishAuthError extends TinyFishError {
  constructor(message: string = "TinyFish API authentication failed. Check TINYFISH_API_KEY.") {
    super(message, 401, "AUTH_ERROR");
    this.name = "TinyFishAuthError";
  }
}

export class TinyFishRateLimitError extends TinyFishError {
  constructor(message: string = "TinyFish rate limit exceeded or quota exhausted.") {
    super(message, 429, "RATE_LIMIT_ERROR");
    this.name = "TinyFishRateLimitError";
  }
}

export class TinyFishTimeoutError extends TinyFishError {
  constructor(message: string = "TinyFish request timed out.") {
    super(message, 504, "TIMEOUT_ERROR");
    this.name = "TinyFishTimeoutError";
  }
}

export interface TinyFishSearchResult {
  position: number;
  title: string;
  url: string;
  snippet?: string;
  siteName?: string;
  date?: string;
}

export interface TinyFishFetchItem {
  url: string;
  finalUrl?: string;
  title?: string;
  description?: string;
  language?: string;
  text?: string;
  status?: string;
  error?: string;
}

export interface StructuredResearchSource {
  title: string;
  url: string;
  finalUrl?: string;
  siteName?: string;
  snippet?: string;
  extractedContent?: string | null;
  summary?: string | null;
  retrievalStatus: "FETCHED" | "FAILED" | "FILTERED_SSRF";
  errorMessage?: string;
  retrievedAt: string;
}

export interface StructuredResearchResult {
  query: string;
  topic?: string;
  mode: "AUTO" | "MANUAL" | "COMBINED";
  status: "COMPLETED" | "FAILED";
  summary: string;
  sources: StructuredResearchSource[];
  retrievalTimestamp: string;
  totalSources: number;
  error?: string;
}

export interface ResearchRequest {
  topic?: string;
  mode: "AUTO" | "MANUAL" | "COMBINED";
  urls?: string[];
  purpose?: string;
  maxSources?: number;
  maxResults?: number;
  throwOnError?: boolean;
}

export interface TinyFishServiceOptions {
  apiKey?: string;
  searchBaseUrl?: string;
  fetchBaseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  maxExtractedLength?: number;
  validateUrl?: (url: string) => Promise<{ isValid: boolean; reason?: string }>;
}

/**
 * Dedicated service adapter for TinyFish Web Search and Extraction API.
 * Encapsulates search, page fetching, SSRF filtering, retries, and M3 contract synthesis.
 */
export class TinyFishService {
  private apiKey?: string;
  private searchBaseUrl: string;
  private fetchBaseUrl: string;
  private timeoutMs: number;
  private maxRetries: number;
  private maxExtractedLength: number;
  private validateUrlFn: (url: string) => Promise<{ isValid: boolean; reason?: string }>;

  constructor(options?: string | TinyFishServiceOptions) {
    if (typeof options === "string") {
      if (options.trim().length === 0) {
        throw new TinyFishError("TinyFish API key is required");
      }
      this.apiKey = options.trim();
      this.searchBaseUrl = "https://api.search.tinyfish.ai";
      this.fetchBaseUrl = "https://api.fetch.tinyfish.ai";
      this.timeoutMs = 15000;
      this.maxRetries = 1;
      this.maxExtractedLength = 10000;
      this.validateUrlFn = validateOutboundUrl;
    } else {
      if (options?.apiKey !== undefined && options.apiKey.trim().length === 0) {
        throw new TinyFishError("TinyFish API key is required");
      }
      this.apiKey = options?.apiKey?.trim();
      this.searchBaseUrl = options?.searchBaseUrl || "https://api.search.tinyfish.ai";
      this.fetchBaseUrl = options?.fetchBaseUrl || "https://api.fetch.tinyfish.ai";
      this.timeoutMs = options?.timeoutMs || 15000;
      this.maxRetries = options?.maxRetries ?? 1;
      this.maxExtractedLength = options?.maxExtractedLength || 10000;
      this.validateUrlFn = options?.validateUrl || validateOutboundUrl;
    }
  }

  private getEffectiveApiKey(): string {
    if (this.apiKey) return this.apiKey;
    return getTinyFishApiKey();
  }

  /**
   * Executes a search query via TinySearch API.
   */
  async search(
    query: string,
    options?: { purpose?: string; limit?: number }
  ): Promise<TinyFishSearchResult[]> {
    if (!query || typeof query !== "string" || query.trim().length === 0) {
      throw new TinyFishError("Search query must not be empty");
    }

    const apiKey = this.getEffectiveApiKey();
    const url = new URL(this.searchBaseUrl);
    url.searchParams.set("query", query.trim());
    if (options?.purpose) {
      url.searchParams.set("purpose", options.purpose.slice(0, 2000));
    }

    const response = await this.executeWithRetry(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await fetch(url.toString(), {
          method: "GET",
          headers: {
            "X-API-Key": apiKey,
            "Accept": "application/json"
          },
          signal: controller.signal
        });
        return res;
      } finally {
        clearTimeout(timeout);
      }
    });

    if (response.status === 401 || response.status === 403) {
      throw new TinyFishAuthError();
    }
    if (response.status === 429) {
      throw new TinyFishRateLimitError();
    }
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new TinyFishError(`TinyFish search failed with status ${response.status}: ${errText}`, response.status);
    }

    const data: any = await response.json();
    const rawResults = Array.isArray(data.results) ? data.results : Array.isArray(data.items) ? data.items : [];
    const limit = options?.limit || 10;

    return rawResults.slice(0, limit).map((r: any, idx: number) => ({
      position: r.position ?? idx + 1,
      title: r.title || "Untitled",
      url: r.url || "",
      snippet: r.snippet || "",
      siteName: r.site_name || r.siteName || "",
      date: r.date || ""
    }));
  }

  /**
   * Fetches and renders up to 10 URLs via TinyFetch API into clean markdown.
   * Validates all target URLs against SSRF protection policies before dispatching.
   */
  async fetchContent(
    urls: string[],
    options?: { purpose?: string; format?: "markdown" | "html" }
  ): Promise<TinyFishFetchItem[]> {
    if (!Array.isArray(urls) || urls.length === 0) {
      return [];
    }

    // Limit to batch maximum of 10 URLs per call as mandated by TinyFish
    const candidateUrls = urls.slice(0, 10);
    const validUrls: string[] = [];
    const ssrfRejected: TinyFishFetchItem[] = [];

    // Pre-validate every URL with SSRF guard
    for (const rawUrl of candidateUrls) {
      const validation = await this.validateUrlFn(rawUrl);
      if (validation.isValid) {
        validUrls.push(rawUrl);
      } else {
        ssrfRejected.push({
          url: rawUrl,
          status: "filtered_ssrf",
          error: `Blocked by SSRF filter: ${validation.reason || "Private or prohibited network target"}`
        });
      }
    }

    if (validUrls.length === 0) {
      return ssrfRejected;
    }

    const apiKey = this.getEffectiveApiKey();
    const payload = {
      urls: validUrls,
      format: options?.format || "markdown",
      purpose: options?.purpose ? options.purpose.slice(0, 2000) : "Extract content for research synthesis"
    };

    const response = await this.executeWithRetry(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs * 2); // Fetch may render JS

      try {
        const res = await fetch(this.fetchBaseUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": apiKey,
            "Accept": "application/json"
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        return res;
      } finally {
        clearTimeout(timeout);
      }
    });

    if (response.status === 401 || response.status === 403) {
      throw new TinyFishAuthError();
    }
    if (response.status === 429) {
      throw new TinyFishRateLimitError();
    }
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new TinyFishError(`TinyFish fetch failed with status ${response.status}: ${errText}`, response.status);
    }

    const data: any = await response.json();
    const results: any[] = Array.isArray(data.results) ? data.results : Array.isArray(data.items) ? data.items : [];
    const errors: any[] = Array.isArray(data.errors) ? data.errors : [];

    const items: TinyFishFetchItem[] = results.map((r: any) => ({
      url: r.url || "",
      finalUrl: r.final_url || r.finalUrl || r.url || "",
      title: r.title || "",
      description: r.description || "",
      language: r.language || "en",
      text: this.truncateContent(r.text || ""),
      status: "completed"
    }));

    for (const err of errors) {
      items.push({
        url: err.url || "",
        status: "failed",
        error: err.error || err.message || "Fetch failed"
      });
    }

    return [...items, ...ssrfRejected];
  }

  /**
   * Conducts end-to-end research in AUTO, MANUAL, or COMBINED mode.
   * Synthesizes findings and formats the documented M3 contract.
   */
  async conductResearch(request: ResearchRequest): Promise<StructuredResearchResult> {
    const { mode, topic, urls = [], purpose } = request;
    const now = new Date().toISOString();

    if (mode === "AUTO" && (!topic || topic.trim().length === 0)) {
      throw new TinyFishError("Topic is required for AUTO research mode");
    }

    if (mode === "MANUAL" && (!urls || urls.length === 0)) {
      throw new TinyFishError("At least one URL is required for MANUAL research mode");
    }

    if (mode === "COMBINED" && (!topic || urls.length === 0)) {
      throw new TinyFishError("Both topic and URLs are required for COMBINED research mode");
    }

    const collectedSources: StructuredResearchSource[] = [];
    const query = topic ? topic.trim() : (urls[0] || "Manual URL inspection");

    try {
      // 1. If AUTO or COMBINED, conduct search first
      if (mode === "AUTO" || mode === "COMBINED") {
        const requestedLimit = request.maxSources ?? request.maxResults;
        const effectiveLimit = requestedLimit
          ? Math.max(1, Math.min(10, requestedLimit))
          : (mode === "COMBINED" ? 4 : 6);

        const searchResults = await this.search(query, {
          purpose: purpose || `Research evidence and key points on topic: ${query}`,
          limit: effectiveLimit
        });

        const urlsToFetch = searchResults.map((s) => s.url).filter(Boolean).slice(0, effectiveLimit);
        let fetchedContent: TinyFishFetchItem[] = [];

        if (urlsToFetch.length > 0) {
          try {
            fetchedContent = await this.fetchContent(urlsToFetch, {
              purpose: `Extract key findings for: ${query}`
            });
          } catch {
            // If fetch fails, keep snippet-based search results
            fetchedContent = [];
          }
        }

        const fetchMap = new Map<string, TinyFishFetchItem>();
        for (const item of fetchedContent) {
          fetchMap.set(item.url, item);
          if (item.finalUrl) fetchMap.set(item.finalUrl, item);
        }

        for (const s of searchResults) {
          const fetched = fetchMap.get(s.url);
          const rawText = fetched?.text || s.snippet || "";
          const cleanText = this.truncateContent(rawText);

          collectedSources.push({
            title: fetched?.title || s.title || s.siteName || "Source",
            url: s.url,
            finalUrl: fetched?.finalUrl || s.url,
            siteName: s.siteName,
            snippet: s.snippet,
            extractedContent: cleanText || null,
            summary: this.generateSourceSummary(cleanText, s.snippet),
            retrievalStatus: fetched?.status === "failed" ? "FAILED" : fetched?.status === "filtered_ssrf" ? "FILTERED_SSRF" : "FETCHED",
            errorMessage: fetched?.error,
            retrievedAt: now
          });
        }
      }

      // 2. If MANUAL or COMBINED, fetch user-supplied URLs
      if (mode === "MANUAL" || mode === "COMBINED") {
        const manualItems = await this.fetchContent(urls.slice(0, 10), {
          purpose: purpose || `Inspect user-provided reference URLs for: ${query}`
        });

        for (const item of manualItems) {
          const rawText = item.text || item.description || "";
          const cleanText = this.truncateContent(rawText);

          // Deduplicate if URL was already added
          const alreadyExists = collectedSources.some(
            (cs) => cs.url === item.url || (item.finalUrl && cs.url === item.finalUrl)
          );

          if (!alreadyExists) {
            const isSSRF = item.status === "filtered_ssrf";
            const isFailed = item.status === "failed";
            const status = isSSRF ? "FILTERED_SSRF" : isFailed ? "FAILED" : "FETCHED";

            collectedSources.push({
              title: item.title || item.url,
              url: item.url,
              finalUrl: item.finalUrl,
              snippet: item.description,
              extractedContent: (isSSRF || isFailed) ? null : (cleanText || null),
              summary: (isSSRF || isFailed) ? null : this.generateSourceSummary(cleanText, item.description),
              retrievalStatus: status,
              errorMessage: item.error,
              retrievedAt: now
            });
          }
        }
      }

      const synthesizedSummary = this.synthesizeOverallSummary(query, collectedSources);

      return {
        query,
        topic: topic || undefined,
        mode,
        status: "COMPLETED",
        summary: synthesizedSummary,
        sources: collectedSources,
        retrievalTimestamp: now,
        totalSources: collectedSources.length
      };
    } catch (err: any) {
      if (request.throwOnError) {
        throw err;
      }
      return {
        query,
        topic: topic || undefined,
        mode,
        status: "FAILED",
        summary: "Research operation failed.",
        sources: collectedSources,
        retrievalTimestamp: now,
        totalSources: collectedSources.length,
        error: err.message || "An unexpected error occurred during research execution"
      };
    }
  }

  /**
   * Truncates content exceeding maxExtractedLength and appends standard notice.
   */
  private truncateContent(text: string): string {
    if (!text || text.length <= this.maxExtractedLength) return text;
    return `${text.slice(0, this.maxExtractedLength)}\n\n... [Truncated for AI generation context]`;
  }

  /**
   * Generates a concise source-level summary without inventing facts.
   */
  private generateSourceSummary(extractedContent?: string, snippet?: string): string {
    const text = extractedContent || snippet || "";
    if (!text || text.trim().length === 0) return "No preview text available.";
    const clean = text.replace(/\s+/g, " ").trim();
    return clean.length > 250 ? `${clean.slice(0, 247)}...` : clean;
  }

  /**
   * Synthesizes an executive research summary across all retrieved sources.
   */
  private synthesizeOverallSummary(query: string, sources: StructuredResearchSource[]): string {
    if (sources.length === 0) {
      return `No sources could be extracted for topic: "${query}".`;
    }

    const uniqueDomains = new Set<string>();
    for (const s of sources) {
      try {
        const u = new URL(s.finalUrl || s.url);
        uniqueDomains.add(u.hostname.replace(/^www\./, ""));
      } catch {}
    }

    const domainList = Array.from(uniqueDomains).slice(0, 5).join(", ");
    const bulletPoints = sources
      .slice(0, 4)
      .map((s, idx) => `• [${s.title}](${s.url}): ${s.summary || s.snippet || "Relevant findings recorded."}`)
      .join("\n");

    return `### Research Brief: ${query}\n\nReviewed ${sources.length} sources across ${uniqueDomains.size} domains (${domainList}).\n\n**Key Findings & Evidence:**\n${bulletPoints}`;
  }

  private async executeWithRetry(fn: () => Promise<Response>): Promise<Response> {
    let attempt = 0;
    while (true) {
      try {
        const res = await fn();
        if (res.status >= 500 && attempt < this.maxRetries) {
          attempt++;
          await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
          continue;
        }
        return res;
      } catch (err: any) {
        if (err.name === "AbortError") {
          throw new TinyFishTimeoutError();
        }
        if (attempt < this.maxRetries) {
          attempt++;
          await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
          continue;
        }
        throw new TinyFishError(`Network error communicating with TinyFish: ${err.message}`);
      }
    }
  }
}

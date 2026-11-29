import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import { TinyFishService, type TinyFishSearchResult, type TinyFishFetchResult } from "../src/services/tinyfish-service.js";

describe("TinyFish Research Service (M2)", () => {
  const originalFetch = globalThis.fetch;
  const mockApiKey = "sk-tinyfish-mock-test-key-for-m2-verification";

  const createMockService = (opts?: any) => {
    return new TinyFishService({
      apiKey: mockApiKey,
      validateUrl: async (url: string) => {
        if (
          url.includes("127.0.0.1") ||
          url.includes("169.254.169.254") ||
          url.includes("localhost") ||
          url.includes("10.0.0.1")
        ) {
          return { isValid: false, reason: "Restricted private IP" };
        }
        return { isValid: true };
      },
      ...opts
    });
  };

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("Initialization & Configuration", () => {
    it("initializes with valid API key", () => {
      const service = new TinyFishService(mockApiKey);
      assert.ok(service);
    });

    it("throws if API key is empty or missing", () => {
      assert.throws(() => new TinyFishService(""), /TinyFish API key is required/);
    });
  });

  describe("SSRF Protection & URL Filtering", () => {
    it("filters out private and cloud metadata URLs from fetch candidates", async () => {
      const service = createMockService();

      let fetchedUrls: string[] = [];
      globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes("api.fetch.tinyfish.ai")) {
          const body = JSON.parse((init?.body as string) || "{}");
          fetchedUrls = body.urls || [];
          return new Response(JSON.stringify({
            results: fetchedUrls.map((u) => ({
              url: u,
              title: "Mock Title",
              text: "Extracted public content"
            })),
            errors: []
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("{}", { status: 200 });
      };

      const result = await service.conductResearch({
        mode: "MANUAL",
        urls: [
          "http://127.0.0.1/admin",
          "http://169.254.169.254/latest/meta-data",
          "http://localhost:3000/internal",
          "https://example.com/safe-article"
        ]
      });

      // The safe URL must be processed, private ones marked as FILTERED_SSRF
      assert.equal(result.sources.length, 4);

      const ssrfSources = result.sources.filter((s) => s.retrievalStatus === "FILTERED_SSRF");
      assert.equal(ssrfSources.length, 3);
      assert.ok(ssrfSources.every((s) => s.extractedContent === null));
      assert.ok(ssrfSources.every((s) => s.errorMessage?.includes("Blocked by SSRF filter")));

      const safeSource = result.sources.find((s) => s.url === "https://example.com/safe-article");
      assert.ok(safeSource);
      assert.equal(safeSource.retrievalStatus, "FETCHED");
      assert.equal(safeSource.extractedContent, "Extracted public content");

      // Verify that TinyFish API was only called with the safe URL
      assert.deepEqual(fetchedUrls, ["https://example.com/safe-article"]);
    });
  });

  describe("Research Modes (AUTO, MANUAL, COMBINED)", () => {
    it("executes AUTO mode by searching then fetching discovered sources", async () => {
      const service = createMockService();

      globalThis.fetch = async (url: string | URL | Request) => {
        const urlStr = url.toString();
        if (urlStr.includes("api.search.tinyfish.ai")) {
          const mockSearch: TinyFishSearchResult = {
            query: "AI Agents 2026",
            results: [
              {
                title: "The Rise of Autonomous AI Agents",
                url: "https://techblog.com/ai-agents-2026",
                snippet: "Autonomous agents are revolutionizing workflow orchestration.",
                site_name: "TechBlog"
              },
              {
                title: "PostgreSQL 16 Multi-Tenant Performance",
                url: "https://dbjournal.org/postgres-16",
                snippet: "Row level security benchmarks in modern clouds.",
                site_name: "DBJournal"
              }
            ],
            total_results: 2
          };
          return new Response(JSON.stringify(mockSearch), { status: 200, headers: { "content-type": "application/json" } });
        }

        if (urlStr.includes("api.fetch.tinyfish.ai")) {
          const mockFetch: TinyFishFetchResult = {
            results: [
              {
                url: "https://techblog.com/ai-agents-2026",
                title: "The Rise of Autonomous AI Agents",
                text: "# The Rise of Autonomous AI Agents\nIn 2026, AI agents interact directly with tools and databases."
              },
              {
                url: "https://dbjournal.org/postgres-16",
                title: "PostgreSQL 16 Multi-Tenant Performance",
                text: "# PostgreSQL 16 Benchmarks\nBenchmarking RLS across 100k tenants shows sub-millisecond overhead."
              }
            ],
            errors: []
          };
          return new Response(JSON.stringify(mockFetch), { status: 200, headers: { "content-type": "application/json" } });
        }

        return new Response("Not found", { status: 404 });
      };

      const result = await service.conductResearch({
        mode: "AUTO",
        topic: "AI Agents 2026",
        purpose: "LinkedIn technical summary"
      });

      assert.equal(result.topic, "AI Agents 2026");
      assert.equal(result.mode, "AUTO");
      assert.equal(result.status, "COMPLETED");
      assert.equal(result.sources.length, 2);
      assert.ok(result.summary.includes("The Rise of Autonomous AI Agents"));
      assert.ok(result.summary.includes("PostgreSQL 16 Multi-Tenant Performance"));
      assert.equal(result.sources[0].retrievalStatus, "FETCHED");
      assert.equal(result.sources[1].retrievalStatus, "FETCHED");
    });

    it("executes MANUAL mode without search call", async () => {
      const service = createMockService();
      let searchCalled = false;

      globalThis.fetch = async (url: string | URL | Request) => {
        const urlStr = url.toString();
        if (urlStr.includes("api.search.tinyfish.ai")) {
          searchCalled = true;
          return new Response("{}", { status: 200 });
        }
        if (urlStr.includes("api.fetch.tinyfish.ai")) {
          return new Response(JSON.stringify({
            results: [{
              url: "https://acme.org/article",
              title: "Acme Article",
              text: "Content of Acme article"
            }],
            errors: []
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("Not found", { status: 404 });
      };

      const result = await service.conductResearch({
        mode: "MANUAL",
        urls: ["https://acme.org/article"],
        purpose: "Deep technical review"
      });

      assert.equal(searchCalled, false, "Search API must not be called in MANUAL mode");
      assert.equal(result.mode, "MANUAL");
      assert.equal(result.sources.length, 1);
      assert.equal(result.sources[0].url, "https://acme.org/article");
      assert.equal(result.sources[0].extractedContent, "Content of Acme article");
    });

    it("executes COMBINED mode deduplicating overlapping search and user URLs", async () => {
      const service = createMockService();

      globalThis.fetch = async (url: string | URL | Request) => {
        const urlStr = url.toString();
        if (urlStr.includes("api.search.tinyfish.ai")) {
          return new Response(JSON.stringify({
            query: "test",
            results: [
              { url: "https://site.com/duplicate", title: "Site Duplicate", snippet: "search snippet" },
              { url: "https://site.com/search-unique", title: "Search Unique", snippet: "search unique snippet" }
            ],
            total_results: 2
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (urlStr.includes("api.fetch.tinyfish.ai")) {
          return new Response(JSON.stringify({
            results: [
              { url: "https://site.com/duplicate", text: "Duplicate content" },
              { url: "https://site.com/search-unique", text: "Search unique content" },
              { url: "https://site.com/manual-unique", text: "Manual unique content" }
            ],
            errors: []
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("Not found", { status: 404 });
      };

      const result = await service.conductResearch({
        mode: "COMBINED",
        topic: "test",
        urls: [
          "https://site.com/duplicate",
          "https://site.com/manual-unique"
        ]
      });

      assert.equal(result.mode, "COMBINED");
      // Total 3 unique URLs (duplicate should only be fetched once)
      assert.equal(result.sources.length, 3);
      const urlsInResult = result.sources.map((s) => s.url);
      assert.ok(urlsInResult.includes("https://site.com/duplicate"));
      assert.ok(urlsInResult.includes("https://site.com/search-unique"));
      assert.ok(urlsInResult.includes("https://site.com/manual-unique"));
    });

    it("respects maxResults parameter in AUTO mode for search and fetch", async () => {
      const service = createMockService();
      let fetchedCount = 0;

      globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes("api.search.tinyfish.ai")) {
          return new Response(JSON.stringify({
            query: "maxResults test",
            results: [
              { url: "https://example.com/1", title: "One" },
              { url: "https://example.com/2", title: "Two" },
              { url: "https://example.com/3", title: "Three" },
              { url: "https://example.com/4", title: "Four" }
            ],
            total_results: 4
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (urlStr.includes("api.fetch.tinyfish.ai")) {
          const body = JSON.parse((init?.body as string) || "{}");
          fetchedCount = (body.urls || []).length;
          return new Response(JSON.stringify({
            results: (body.urls || []).map((u: string) => ({ url: u, text: `Content for ${u}` })),
            errors: []
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("Not found", { status: 404 });
      };

      const result = await service.conductResearch({
        mode: "AUTO",
        topic: "maxResults test",
        maxResults: 2
      });

      assert.equal(result.sources.length, 2);
      assert.equal(fetchedCount, 2);
    });
  });

  describe("Content Truncation & Contract Guard (10,000 max chars)", () => {
    it("truncates extracted content exceeding 10k characters to prevent DB and LLM bloat", async () => {
      const service = createMockService();
      const massiveText = "A".repeat(15000);

      globalThis.fetch = async () => {
        return new Response(JSON.stringify({
          results: [{
            url: "https://longread.org/massive",
            title: "Massive Report",
            text: massiveText
          }],
          errors: []
        }), { status: 200, headers: { "content-type": "application/json" } });
      };

      const result = await service.conductResearch({
        mode: "MANUAL",
        urls: ["https://longread.org/massive"]
      });

      assert.equal(result.sources.length, 1);
      const content = result.sources[0].extractedContent || "";
      assert.ok(content.length < 11000);
      assert.ok(content.endsWith("[Truncated for AI generation context]"));
    });
  });

  describe("Error Resilience & Graceful Degradation", () => {
    it("handles partial fetch errors without crashing the entire research session", async () => {
      const service = createMockService();

      globalThis.fetch = async () => {
        return new Response(JSON.stringify({
          results: [
            { url: "https://ok.com/article", title: "OK", text: "Good text" }
          ],
          errors: [
            { url: "https://broken.com/article", error: "HTTP 404 Not Found" }
          ]
        }), { status: 200, headers: { "content-type": "application/json" } });
      };

      const result = await service.conductResearch({
        mode: "MANUAL",
        urls: ["https://ok.com/article", "https://broken.com/article"]
      });

      assert.equal(result.status, "COMPLETED");
      assert.equal(result.sources.length, 2);

      const okSource = result.sources.find((s) => s.url === "https://ok.com/article");
      assert.equal(okSource?.retrievalStatus, "FETCHED");

      const brokenSource = result.sources.find((s) => s.url === "https://broken.com/article");
      assert.equal(brokenSource?.retrievalStatus, "FAILED");
      assert.equal(brokenSource?.errorMessage, "HTTP 404 Not Found");
    });

    it("throws appropriate error if TinyFish returns 401 Unauthorized", async () => {
      const service = new TinyFishService("invalid-key");

      globalThis.fetch = async () => {
        return new Response(JSON.stringify({ error: "Invalid API key" }), {
          status: 401,
          headers: { "content-type": "application/json" }
        });
      };

      await assert.rejects(
        async () => {
          await service.conductResearch({ mode: "AUTO", topic: "test", throwOnError: true });
        },
        /TinyFish.*401|TinyFishAuthError/
      );
    });
  });
});

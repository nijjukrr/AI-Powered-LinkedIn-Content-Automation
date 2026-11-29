import { getOpenAiTextModel, getGeminiImageModel } from "../config/env.js";
import { validateImageBuffer, type AllowedImageMimeType, type ValidatedImageMeta } from "./storage-service.js";
import { validateGeneratedPostPayload, type BuiltGenerationPrompts, type ValidatedGeneratedPost } from "./prompt-builder.js";

export class AiProviderError extends Error {
  constructor(
    message: string,
    public readonly provider: "OPENAI" | "GEMINI",
    public readonly status?: number,
    public readonly retryable: boolean = false
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

export interface TextGenerationResult {
  post: ValidatedGeneratedPost;
  model: string;
  tokensUsed?: number;
}

export interface ImageGenerationResult {
  buffer: Buffer;
  meta: ValidatedImageMeta;
  model: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function maskApiKey(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

async function fetchWithTimeoutAndRetry(
  url: string,
  init: RequestInit,
  provider: "OPENAI" | "GEMINI",
  timeoutMs: number,
  maxRetries: number,
  fetchFn: FetchLike
): Promise<Response> {
  let attempt = 0;
  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(url, { ...init, signal: controller.signal });
      if (response.status >= 500 && attempt < maxRetries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 400 * attempt));
        continue;
      }
      return response;
    } catch (err: any) {
      if (err?.name === "AbortError") {
        if (attempt < maxRetries) {
          attempt++;
          continue;
        }
        throw new AiProviderError(`${provider} request timed out after ${timeoutMs}ms`, provider, 504, true);
      }
      if (attempt < maxRetries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 400 * attempt));
        continue;
      }
      throw new AiProviderError(`${provider} network error: ${err?.message || "Unknown"}`, provider, 502, true);
    } finally {
      clearTimeout(timer);
    }
  }
}

export const LINKEDIN_POST_JSON_SCHEMA = {
  name: "linkedin_post_generation",
  strict: true,
  schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      body: { type: "string" },
      hashtags: {
        type: "array",
        items: { type: "string" }
      },
      imagePrompt1: { type: "string" },
      imagePrompt2: { type: "string" }
    },
    required: ["title", "body", "hashtags", "imagePrompt1", "imagePrompt2"],
    additionalProperties: false
  }
} as const;

export class OpenAiTextAdapter {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchFn: FetchLike;

  constructor(options?: {
    baseUrl?: string;
    model?: string;
    timeoutMs?: number;
    maxRetries?: number;
    fetchFn?: FetchLike;
  }) {
    this.baseUrl = options?.baseUrl || "https://api.openai.com/v1/chat/completions";
    this.model = options?.model || getOpenAiTextModel();
    this.timeoutMs = options?.timeoutMs ?? 25000;
    this.maxRetries = options?.maxRetries ?? 1;
    this.fetchFn = options?.fetchFn || fetch;
  }

  async generatePost(apiKey: string, prompts: BuiltGenerationPrompts): Promise<TextGenerationResult> {
    if (!apiKey || apiKey.trim().length < 10) {
      throw new AiProviderError("OpenAI API key is missing or malformed", "OPENAI", 401, false);
    }

    const response = await fetchWithTimeoutAndRetry(
      this.baseUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey.trim()}`
        },
        body: JSON.stringify({
          model: this.model,
          max_completion_tokens: 2048,
          reasoning: { effort: "low" },
          response_format: {
            type: "json_schema",
            json_schema: LINKEDIN_POST_JSON_SCHEMA
          },
          messages: [
            { role: "system", content: prompts.systemPrompt },
            { role: "user", content: prompts.userPrompt }
          ]
        })
      },
      "OPENAI",
      this.timeoutMs,
      this.maxRetries,
      this.fetchFn
    );

    if (response.status === 401 || response.status === 403) {
      throw new AiProviderError("OpenAI API key is invalid or expired", "OPENAI", response.status, false);
    }
    if (response.status === 429) {
      throw new AiProviderError("OpenAI rate limit or quota exceeded", "OPENAI", 429, true);
    }
    if (!response.ok) {
      throw new AiProviderError(`OpenAI returned HTTP ${response.status}`, "OPENAI", response.status, response.status >= 500);
    }

    const data: any = await response.json();
    const message = data?.choices?.[0]?.message;
    if (message?.refusal) {
      throw new AiProviderError(`OpenAI refused generation request: ${String(message.refusal)}`, "OPENAI", 422, false);
    }
    const content = message?.content;
    if (!content || typeof content !== "string") {
      throw new AiProviderError("OpenAI returned an empty completion payload", "OPENAI", 502, true);
    }

    const post = validateGeneratedPostPayload(content);
    const tokensUsed = typeof data?.usage?.total_tokens === "number" ? data.usage.total_tokens : undefined;

    return {
      post,
      model: data?.model || this.model,
      tokensUsed
    };
  }
}

export class GeminiImageAdapter {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchFn: FetchLike;

  constructor(options?: {
    baseUrl?: string;
    model?: string;
    timeoutMs?: number;
    maxRetries?: number;
    fetchFn?: FetchLike;
  }) {
    this.model = options?.model || getGeminiImageModel();
    this.baseUrl =
      options?.baseUrl ||
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    this.timeoutMs = options?.timeoutMs ?? 35000;
    this.maxRetries = options?.maxRetries ?? 1;
    this.fetchFn = options?.fetchFn || fetch;
  }

  async generateImage(apiKey: string, prompt: string): Promise<ImageGenerationResult> {
    if (!apiKey || apiKey.trim().length < 10) {
      throw new AiProviderError("Gemini API key is missing or malformed", "GEMINI", 401, false);
    }

    const response = await fetchWithTimeoutAndRetry(
      this.baseUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey.trim()
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Generate a realistic, professional LinkedIn editorial image: ${prompt}`
                }
              ]
            }
          ],
          generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
            imageConfig: {
              aspectRatio: "1:1"
            }
          }
        })
      },
      "GEMINI",
      this.timeoutMs,
      this.maxRetries,
      this.fetchFn
    );

    if (response.status === 401 || response.status === 403 || response.status === 400) {
      const bodyText = await response.text().catch(() => "");
      if (response.status === 401 || response.status === 403 || /api key/i.test(bodyText)) {
        throw new AiProviderError("Gemini API key is invalid or unauthorized", "GEMINI", response.status, false);
      }
      throw new AiProviderError(`Gemini rejected image request (HTTP ${response.status})`, "GEMINI", response.status, false);
    }
    if (response.status === 429) {
      throw new AiProviderError("Gemini rate limit or quota exceeded", "GEMINI", 429, true);
    }
    if (!response.ok) {
      throw new AiProviderError(`Gemini returned HTTP ${response.status}`, "GEMINI", response.status, response.status >= 500);
    }

    const data: any = await response.json();
    const parts: any[] = data?.candidates?.[0]?.content?.parts || [];
    const imagePart = parts.find((p) => p?.inlineData?.data);
    if (!imagePart) {
      throw new AiProviderError("Gemini response did not contain inlineData image bytes", "GEMINI", 502, true);
    }

    const base64Data = String(imagePart.inlineData.data);
    const declaredMime = String(imagePart.inlineData.mimeType || "image/png") as AllowedImageMimeType;
    const buffer = Buffer.from(base64Data, "base64");
    const meta = validateImageBuffer(buffer, declaredMime);

    return {
      buffer,
      meta,
      model: this.model
    };
  }
}

import type { Request, Response, NextFunction, RequestHandler } from "express";

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

interface ClientRecord {
  count: number;
  resetTime: number;
}

/**
 * Rate Limit Store Interface.
 *
 * In single-instance local development environments, MemoryRateLimitStore is used.
 * In multi-instance or containerized production clusters, distributed rate-limiting
 * requires a shared store (e.g., Redis via rate-limit-redis or a PostgreSQL shared table)
 * so multiple server instances share client request counters.
 */
export interface RateLimitStore {
  increment(key: string, windowMs: number): Promise<{ count: number; resetTime: number }> | { count: number; resetTime: number };
  reset(): Promise<void> | void;
}

/**
 * DEVELOPMENT-ONLY in-memory rate-limit store.
 * WARNING: Counters reset upon process restart and are NOT shared across multiple server instances.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private store: Map<string, ClientRecord> = new Map();

  increment(key: string, windowMs: number): { count: number; resetTime: number } {
    const now = Date.now();
    const existing = this.store.get(key);

    if (!existing || existing.resetTime <= now) {
      const record: ClientRecord = { count: 1, resetTime: now + windowMs };
      this.store.set(key, record);
      return record;
    }

    existing.count += 1;
    return existing;
  }

  reset(): void {
    this.store.clear();
  }
}

/**
 * Creates an Express rate-limiting middleware adhering to IETF RateLimit header conventions.
 */
export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const {
    windowMs,
    maxRequests,
    keyGenerator = (req: Request) => req.ip ?? req.socket.remoteAddress ?? "unknown-client",
    message = "Too many requests. Please try again later."
  } = options;

  const store = new MemoryRateLimitStore();

  return (req: Request, res: Response, next: NextFunction) => {
    // Skip rate-limiting during automated testing if explicitly disabled via environment
    if (process.env.DISABLE_RATE_LIMITS === "true") {
      return next();
    }

    const key = keyGenerator(req);
    const { count, resetTime } = store.increment(key, windowMs);
    const now = Date.now();
    const remaining = Math.max(0, maxRequests - count);
    const resetSeconds = Math.max(1, Math.ceil((resetTime - now) / 1000));

    res.setHeader("RateLimit-Limit", maxRequests);
    res.setHeader("RateLimit-Remaining", remaining);
    res.setHeader("RateLimit-Reset", resetSeconds);

    if (count > maxRequests) {
      res.setHeader("Retry-After", resetSeconds);
      return res.status(429).json({
        error: message,
        retryAfterSeconds: resetSeconds
      });
    }

    return next();
  };
}

// 1. Auth Rate Limiter: 15 minutes window, 10 requests per IP
export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: "Too many authentication attempts. Please try again later."
});

// 2. Schedule Trigger Rate Limiter: 1 hour window, 20 requests per authenticated user (or IP fallback)
export const triggerRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 20,
  keyGenerator: (req: Request) => {
    const userId = (req.res?.locals?.userId as string) ?? req.ip ?? "anonymous";
    return `trigger:${userId}`;
  },
  message: "Rate limit exceeded for manual schedule executions. Please try again later."
});

// 3. General Sensitive API Rate Limiter: 15 minutes window, 100 requests per IP
export const generalApiRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 100
});

// 4. Research Rate Limiter: 10 minutes window, 30 requests per authenticated user
export const researchRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 30,
  keyGenerator: (req: Request) => {
    const userId = (req.res?.locals?.userId as string) ?? req.ip ?? "anonymous";
    return `research:${userId}`;
  },
  message: "Rate limit exceeded for research queries. Please wait a few moments before trying again."
});

// 5. AI Generation Rate Limiter: 10 minutes window, 20 requests per authenticated user
export const generationRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 20,
  keyGenerator: (req: Request) => {
    const userId = (req.res?.locals?.userId as string) ?? req.ip ?? "anonymous";
    return `generation:${userId}`;
  },
  message: "Rate limit exceeded for AI content generation. Please wait before trying again."
});

// 6. LinkedIn OAuth Rate Limiter: 15 minutes window, 20 requests per user/IP
export const linkedinOAuthRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 20,
  keyGenerator: (req: Request) => {
    const userId = (req.res?.locals?.userId as string) ?? req.ip ?? "anonymous";
    return `linkedin-oauth:${userId}`;
  },
  message: "Too many LinkedIn OAuth attempts. Please wait before trying again."
});

// 7. LinkedIn Publishing Rate Limiter: 15 minutes window, 15 publish attempts per user
export const linkedinPublishRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
  keyGenerator: (req: Request) => {
    const userId = (req.res?.locals?.userId as string) ?? req.ip ?? "anonymous";
    return `linkedin-publish:${userId}`;
  },
  message: "Rate limit exceeded for LinkedIn publishing. Please wait before publishing again."
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRateLimiter, MemoryRateLimitStore } from "../src/middleware/rate-limiter.js";

describe("Rate Limiter Middleware & Store", () => {
  it("tracks and increments request counts correctly in MemoryRateLimitStore", () => {
    const store = new MemoryRateLimitStore();
    const key = "test-client-1";
    const windowMs = 5000;

    const r1 = store.increment(key, windowMs);
    assert.equal(r1.count, 1);

    const r2 = store.increment(key, windowMs);
    assert.equal(r2.count, 2);

    const otherClient = store.increment("test-client-2", windowMs);
    assert.equal(otherClient.count, 1, "Separate client keys must be isolated");
  });

  it("resets count when window expires", async () => {
    const store = new MemoryRateLimitStore();
    const key = "expiring-client";
    const shortWindowMs = 20;

    store.increment(key, shortWindowMs);
    await new Promise((r) => setTimeout(r, 30));

    const afterExpiry = store.increment(key, shortWindowMs);
    assert.equal(afterExpiry.count, 1, "Count should reset after window expires");
  });

  it("middleware sets RateLimit headers and passes requests under limit", () => {
    const limiter = createRateLimiter({
      windowMs: 60000,
      maxRequests: 5,
      keyGenerator: () => "mock-user-req"
    });

    let nextCalled = false;
    const req: any = {};
    const headers: Record<string, any> = {};
    const res: any = {
      setHeader: (name: string, value: any) => {
        headers[name] = value;
      },
      status: () => res,
      json: () => {}
    };

    limiter(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(headers["RateLimit-Limit"], 5);
    assert.equal(headers["RateLimit-Remaining"], 4);
    assert.ok(headers["RateLimit-Reset"] > 0);
  });

  it("middleware returns HTTP 429 when max requests is exceeded", () => {
    const limiter = createRateLimiter({
      windowMs: 60000,
      maxRequests: 2,
      keyGenerator: () => "spamming-client"
    });

    const req: any = {};
    let statusReturned = 0;
    let jsonBody: any = null;
    const headers: Record<string, any> = {};

    const res: any = {
      setHeader: (name: string, value: any) => {
        headers[name] = value;
      },
      status: (code: number) => {
        statusReturned = code;
        return res;
      },
      json: (body: any) => {
        jsonBody = body;
      }
    };

    // First request - pass
    limiter(req, res, () => {});
    // Second request - pass
    limiter(req, res, () => {});
    // Third request - reject with 429
    let thirdNext = false;
    limiter(req, res, () => {
      thirdNext = true;
    });

    assert.equal(thirdNext, false, "Next function must not be called when rate limited");
    assert.equal(statusReturned, 429);
    assert.ok(headers["Retry-After"] > 0);
    assert.ok(jsonBody.error.includes("Too many requests"));
  });
});

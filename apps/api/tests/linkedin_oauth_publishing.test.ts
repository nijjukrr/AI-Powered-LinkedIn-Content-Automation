import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import request from "supertest";
import {
  LinkedInService,
  LinkedInServiceError,
  formatLinkedInCommentary,
  buildLinkedInPostUrl,
  LINKEDIN_MAX_COMMENTARY_CHARS,
  type LinkedInFetchFn
} from "../src/services/linkedin-service.js";
import { StorageService } from "../src/services/storage-service.js";
import { decrypt } from "../src/utils/crypto.js";
import { getLinkedInConfig } from "../src/config/env.js";
import { MOCK_PNG_1X1 } from "../src/dev/mock-n8n-server.js";

const TEST_KEY_HEX = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function ensureTestEnv() {
  process.env.NODE_ENV = "test";
  process.env.ENCRYPTION_KEY = TEST_KEY_HEX;
  process.env.JWT_SECRET = "test-jwt-secret-that-is-at-least-32-characters-long";
  process.env.LINKEDIN_CLIENT_ID = "test-li-client-id";
  process.env.LINKEDIN_CLIENT_SECRET = "test-li-client-secret";
  process.env.LINKEDIN_REDIRECT_URI = "http://localhost:4000/api/auth/linkedin/callback";
  process.env.LINKEDIN_API_VERSION = "202502";
}

function createInMemoryLinkedInPrisma() {
  const states = new Map<string, any>();
  const connections = new Map<string, any>();
  const publishRecords = new Map<string, any>();
  const jobs = new Map<string, any>();

  return {
    states,
    connections,
    publishRecords,
    jobs,
    linkedInOAuthState: {
      create: async ({ data }: any) => {
        const rec = { ...data, consumedAt: null, createdAt: new Date() };
        states.set(data.stateHash, rec);
        return rec;
      },
      findUnique: async ({ where }: any) => states.get(where.stateHash) ?? null,
      updateMany: async ({ where, data }: any) => {
        const rec = states.get(where.stateHash);
        if (!rec || rec.consumedAt !== null || rec.expiresAt <= where.expiresAt.gt) {
          return { count: 0 };
        }
        rec.consumedAt = data.consumedAt;
        return { count: 1 };
      }
    },
    linkedInConnection: {
      findUnique: async ({ where }: any) => connections.get(where.userId) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const existing = connections.get(where.userId);
        const now = new Date();
        const rec = existing
          ? { ...existing, ...update, updatedAt: now }
          : { id: `conn_${connections.size + 1}`, ...create, createdAt: now, updatedAt: now };
        connections.set(where.userId, rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const existing = connections.get(where.userId);
        if (!existing) throw new Error("Not found");
        const next = { ...existing, ...data, updatedAt: new Date() };
        connections.set(where.userId, next);
        return next;
      }
    },
    linkedInPublishRecord: {
      findUnique: async ({ where }: any) => {
        const key = `${where.userId_idempotencyKey.userId}:${where.userId_idempotencyKey.idempotencyKey}`;
        for (const rec of publishRecords.values()) {
          if (`${rec.userId}:${rec.idempotencyKey}` === key) return rec;
        }
        return null;
      },
      findFirst: async ({ where }: any) => {
        const rec = publishRecords.get(where.id);
        return rec && rec.userId === where.userId ? rec : null;
      },
      findMany: async ({ where }: any) =>
        Array.from(publishRecords.values())
          .filter((r) => r.userId === where.userId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      create: async ({ data }: any) => {
        const now = new Date();
        const rec = {
          id: `pub_${publishRecords.size + 1}`,
          ...data,
          createdAt: now,
          updatedAt: now
        };
        publishRecords.set(rec.id, rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const existing = publishRecords.get(where.id);
        if (!existing) throw new Error("Not found");
        const next = { ...existing, ...data, updatedAt: new Date() };
        publishRecords.set(where.id, next);
        return next;
      }
    },
    generationJob: {
      findFirst: async ({ where }: any) => {
        const job = jobs.get(where.id);
        return job && job.userId === where.userId ? job : null;
      }
    }
  };
}

function makeMockResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  const hdrs = new Headers(headers);
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => hdrs.get(name) },
    text: async () => text,
    json: async () => (typeof body === "string" ? JSON.parse(body) : body)
  };
}

describe("LinkedIn OAuth 2.0 & Official Posts API Integration (M4)", () => {
  it("formats LinkedIn commentary, deduplicates hashtags, and enforces 3000-char limit", () => {
    const formatted = formatLinkedInCommentary("Title", "Body text", ["#AI", "ai", "#Engineering!"]);
    assert.equal(formatted, "Title\n\nBody text\n\n#AI #Engineering");

    assert.throws(() => formatLinkedInCommentary("  ", " ", []), /empty/i);
    assert.throws(
      () => formatLinkedInCommentary("Title", "x".repeat(LINKEDIN_MAX_COMMENTARY_CHARS), []),
      /3000-character limit/
    );

    assert.equal(
      buildLinkedInPostUrl("urn:li:share:123456"),
      "https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A123456/"
    );
    assert.equal(buildLinkedInPostUrl("invalid-urn"), null);
  });

  it("enforces HTTPS redirect URI in production config", () => {
    ensureTestEnv();
    process.env.NODE_ENV = "production";
    process.env.LINKEDIN_REDIRECT_URI = "http://localhost:4000/api/auth/linkedin/callback";
    assert.throws(() => getLinkedInConfig(), /HTTPS in production/);
    ensureTestEnv();
  });

  it("completes OAuth 2.0 flow, encrypts tokens at rest, prevents state replay/mismatch, and disconnects cleanly", async () => {
    ensureTestEnv();
    const prisma = createInMemoryLinkedInPrisma();
    const storage = new StorageService({
      s3Config: null,
      allowLocalFallback: true,
      localDevDir: path.join(os.tmpdir(), `li-test-storage-${Date.now()}`)
    });

    const fetchFn: LinkedInFetchFn = async (url) => {
      if (url.endsWith("/accessToken")) {
        return makeMockResponse(200, {
          access_token: "li-secret-access-token-xyz",
          expires_in: 5184000,
          scope: "openid profile email w_member_social"
        });
      }
      if (url.endsWith("/v2/userinfo")) {
        return makeMockResponse(200, {
          sub: "member_abc_123",
          name: "Grace Hopper",
          email: "grace@example.com",
          picture: "https://media.licdn.com/avatar.jpg"
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const svc = new LinkedInService({ prisma: prisma as any, storageService: storage, fetchFn });

    const { authUrl, state } = await svc.createAuthorizationUrl("user_1", "/studio");
    assert.ok(authUrl.includes("client_id=test-li-client-id"));
    assert.ok(authUrl.includes("w_member_social"));

    // Cross-user state mismatch rejected
    await assert.rejects(
      () => svc.handleOAuthCallback({ code: "code1", state, expectedUserId: "user_2" }),
      (err: any) => err instanceof LinkedInServiceError && err.code === "OAUTH_STATE_USER_MISMATCH"
    );

    // Valid callback succeeds and encrypts token at rest
    const cbRes = await svc.handleOAuthCallback({ code: "code1", state, expectedUserId: "user_1" });
    assert.equal(cbRes.connection.connected, true);
    assert.equal(cbRes.connection.displayName, "Grace Hopper");
    assert.equal(cbRes.connection.authorUrn, "urn:li:person:member_abc_123");
    assert.equal(JSON.stringify(cbRes).includes("li-secret-access-token-xyz"), false);

    const rawRow = prisma.connections.get("user_1");
    assert.ok(rawRow.encryptedAccessToken.startsWith("v1:"));
    assert.equal(decrypt(rawRow.encryptedAccessToken), "li-secret-access-token-xyz");

    // Replayed state rejected
    await assert.rejects(
      () => svc.handleOAuthCallback({ code: "code1", state, expectedUserId: "user_1" }),
      (err: any) => err instanceof LinkedInServiceError && err.code === "OAUTH_STATE_REPLAYED"
    );

    // Authorization denial handled
    await assert.rejects(
      () => svc.handleOAuthCallback({ error: "access_denied" }),
      (err: any) => err instanceof LinkedInServiceError && err.code === "OAUTH_ACCESS_DENIED"
    );

    // Missing scope rejected
    const svcMissingScope = new LinkedInService({
      prisma: prisma as any,
      storageService: storage,
      fetchFn: async () =>
        makeMockResponse(200, { access_token: "tok", expires_in: 3600, scope: "openid profile" })
    });
    const s2 = await svcMissingScope.createAuthorizationUrl("user_1");
    await assert.rejects(
      () => svcMissingScope.handleOAuthCallback({ code: "c2", state: s2.state, expectedUserId: "user_1" }),
      (err: any) => err instanceof LinkedInServiceError && err.code === "OAUTH_MISSING_SCOPE"
    );

    // Disconnect clears tokens
    const disconnected = await svc.disconnect("user_1");
    assert.equal(disconnected.connected, false);
    assert.equal(disconnected.status, "DISCONNECTED");
    assert.equal(prisma.connections.get("user_1").encryptedAccessToken, "");
  });

  it("publishes text and image posts via official Posts API with idempotency and error handling", async () => {
    ensureTestEnv();
    const prisma = createInMemoryLinkedInPrisma();
    const storage = new StorageService({
      s3Config: null,
      allowLocalFallback: true,
      localDevDir: path.join(os.tmpdir(), `li-pub-storage-${Date.now()}`)
    });

    const storageKey = "generations/user_1/job_1/variation-1.png";
    await storage.putObject(storageKey, MOCK_PNG_1X1, "image/png");
    prisma.jobs.set("job_1", {
      id: "job_1",
      userId: "user_1",
      post: { id: "gpost_1", selectedImageId: "img_1" },
      images: [{ id: "img_1", variationIndex: 1, storageKey, mimeType: "image/png", status: "READY" }]
    });

    let postCalls = 0;
    let uploadedBinaryLen = 0;
    let capturedPostPayload: any = null;
    let capturedPostHeaders: Record<string, string> = {};

    const fetchFn: LinkedInFetchFn = async (url, init) => {
      if (url.endsWith("/accessToken")) {
        return makeMockResponse(200, {
          access_token: "li-pub-token-abc",
          expires_in: 5184000,
          scope: "openid profile email w_member_social"
        });
      }
      if (url.endsWith("/v2/userinfo")) {
        return makeMockResponse(200, { sub: "member_pub_1", name: "Linus" });
      }
      if (url.includes("/rest/images?action=initializeUpload")) {
        return makeMockResponse(200, {
          value: {
            uploadUrl: "https://api.linkedin.com/mediaUpload/mock-upload",
            image: "urn:li:image:img999"
          }
        });
      }
      if (url === "https://api.linkedin.com/mediaUpload/mock-upload") {
        uploadedBinaryLen = (init?.body as Uint8Array)?.byteLength ?? 0;
        return makeMockResponse(201, "");
      }
      if (url.endsWith("/rest/posts")) {
        postCalls++;
        capturedPostHeaders = (init?.headers as Record<string, string>) || {};
        capturedPostPayload = JSON.parse(String(init?.body || "{}"));
        return makeMockResponse(201, "", { "x-restli-id": "urn:li:share:777888999" });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const svc = new LinkedInService({ prisma: prisma as any, storageService: storage, fetchFn });
    const { state } = await svc.createAuthorizationUrl("user_1");
    await svc.handleOAuthCallback({ code: "c_pub", state, expectedUserId: "user_1" });

    // Confirmation required
    await assert.rejects(
      () =>
        svc.publishPost({
          userId: "user_1",
          title: "T",
          body: "B",
          hashtags: [],
          idempotencyKey: "idem_unconfirmed_1",
          confirmed: false
        }),
      (err: any) => err instanceof LinkedInServiceError && err.code === "CONFIRMATION_REQUIRED"
    );

    // Image post publish succeeds
    const pub1 = await svc.publishPost({
      userId: "user_1",
      generationJobId: "job_1",
      title: "Architecture Notes",
      body: "Encrypt tokens at rest and require explicit confirmation.",
      hashtags: ["#Security", "#LinkedIn"],
      includeImage: true,
      idempotencyKey: "idem_pub_img_1",
      confirmed: true
    });

    assert.equal(pub1.deduplicated, false);
    assert.equal(pub1.record.status, "PUBLISHED");
    assert.equal(pub1.record.linkedinImageUrn, "urn:li:image:img999");
    assert.equal(pub1.record.linkedinPostUrn, "urn:li:share:777888999");
    assert.equal(uploadedBinaryLen, MOCK_PNG_1X1.length);
    assert.equal(capturedPostHeaders["X-Restli-Protocol-Version"], "2.0.0");
    assert.equal(capturedPostHeaders["LinkedIn-Version"], "202502");
    assert.equal(capturedPostPayload.author, "urn:li:person:member_pub_1");
    assert.equal(capturedPostPayload.content.media.id, "urn:li:image:img999");

    // Duplicate publish with same idempotencyKey does NOT call LinkedIn again
    const pubDup = await svc.publishPost({
      userId: "user_1",
      generationJobId: "job_1",
      title: "Architecture Notes",
      body: "Encrypt tokens at rest and require explicit confirmation.",
      hashtags: ["#Security", "#LinkedIn"],
      includeImage: true,
      idempotencyKey: "idem_pub_img_1",
      confirmed: true
    });
    assert.equal(pubDup.deduplicated, true);
    assert.equal(postCalls, 1);

    // Failure tests: 429 rate limit, 401 expired token
    const svc429 = new LinkedInService({
      prisma: prisma as any,
      storageService: storage,
      fetchFn: async () => makeMockResponse(429, { message: "Too many requests" })
    });
    await assert.rejects(
      () =>
        svc429.publishPost({
          userId: "user_1",
          title: "Rate limit",
          body: "Test",
          hashtags: [],
          idempotencyKey: "idem_429_test",
          confirmed: true
        }),
      (err: any) => err instanceof LinkedInServiceError && err.statusCode === 429
    );

    const svc401 = new LinkedInService({
      prisma: prisma as any,
      storageService: storage,
      fetchFn: async () => makeMockResponse(401, { message: "Invalid token" })
    });
    await assert.rejects(
      () =>
        svc401.publishPost({
          userId: "user_1",
          title: "Expired",
          body: "Test",
          hashtags: [],
          idempotencyKey: "idem_401_test",
          confirmed: true
        }),
      (err: any) => err instanceof LinkedInServiceError && err.statusCode === 401
    );
    assert.equal(prisma.connections.get("user_1").status, "EXPIRED");
  });

  it("enforces authentication and validation on Express LinkedIn routes", async () => {
    ensureTestEnv();
    const { default: app } = await import("../src/app.js");
    const r1 = await request(app).get("/api/auth/linkedin");
    assert.equal(r1.status, 401);
    const r2 = await request(app).get("/api/auth/linkedin/status");
    assert.equal(r2.status, 401);
    const r3 = await request(app).delete("/api/auth/linkedin");
    assert.equal(r3.status, 401);
    const r4 = await request(app).post("/api/linkedin/publish").send({ confirmed: false });
    assert.equal(r4.status, 401);
    const r5 = await request(app).get("/api/linkedin/posts");
    assert.equal(r5.status, 401);
  });
});

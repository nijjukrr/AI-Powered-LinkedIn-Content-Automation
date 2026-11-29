import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";
process.env.ENCRYPTION_KEY =
  process.env.ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.N8N_WEBHOOK_SECRET =
  process.env.N8N_WEBHOOK_SECRET || "ci-webhook-secret-that-is-at-least-32-characters";

import app from "../src/app.js";
import { EntitlementService, EntitlementError } from "../src/services/entitlement-service.js";
import { GenerationService } from "../src/services/generation-service.js";
import { OpenAiTextAdapter, GeminiImageAdapter, AiProviderError } from "../src/services/ai-provider-adapters.js";
import { StorageService } from "../src/services/storage-service.js";
import { NonceService } from "../src/services/nonce-service.js";
import { encrypt } from "../src/utils/crypto.js";
import { signWebhookPayload } from "../src/utils/webhook-signer.js";

const VALID_PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
);

/**
 * In-memory atomic transactional Prisma mock supporting concurrency tests
 * for FreeGenerationEntitlement, GenerationJob, GeneratedPost, GeneratedImage, and ProviderConnection.
 */
function createMockM3Prisma() {
  const entitlements = new Map<string, any>();
  const providers = new Map<string, any>();
  const jobs = new Map<string, any>();
  const posts = new Map<string, any>();
  const images = new Map<string, any>();
  const usages: any[] = [];
  const researchSessions = new Map<string, any>();

  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${seq++}`;

  const hydrateJob = (job: any) => ({
    ...job,
    post: Array.from(posts.values()).find((p) => p.jobId === job.id) || null,
    images: Array.from(images.values())
      .filter((i) => i.jobId === job.id)
      .sort((a, b) => a.variationIndex - b.variationIndex),
    usages: usages.filter((u) => u.jobId === job.id),
    researchSession: job.researchSessionId ? researchSessions.get(job.researchSessionId) || null : null
  });

  const client: any = {
    $transaction: async (fn: any) => fn(client),
    freeGenerationEntitlement: {
      upsert: async ({ where, create }: any) => {
        if (!entitlements.has(where.userId)) {
          entitlements.set(where.userId, {
            id: nextId("ent"),
            userId: create.userId,
            status: create.status || "AVAILABLE",
            reservedJobId: null,
            reservedAt: null,
            consumedAt: null,
            refundedAt: null,
            lastFailureReason: null
          });
        }
        return entitlements.get(where.userId);
      },
      updateMany: async ({ where, data }: any) => {
        const cur = entitlements.get(where.userId);
        if (!cur) return { count: 0 };
        if (where.status && cur.status !== where.status) return { count: 0 };
        if (where.reservedJobId && cur.reservedJobId !== where.reservedJobId) return { count: 0 };
        Object.assign(cur, data);
        return { count: 1 };
      },
      findUnique: async ({ where }: any) => entitlements.get(where.userId) || null,
      findUniqueOrThrow: async ({ where }: any) => {
        const row = entitlements.get(where.userId);
        if (!row) throw new Error("Not found");
        return row;
      }
    },
    providerConnection: {
      findMany: async ({ where }: any) =>
        Array.from(providers.values()).filter(
          (p) => p.userId === where.userId && (where.isActive === undefined || p.isActive === where.isActive)
        ),
      setMock: (userId: string, provider: "OPENAI" | "GEMINI", key: string) => {
        providers.set(`${userId}:${provider}`, {
          id: nextId("prov"),
          userId,
          provider,
          encryptedApiKey: encrypt(key),
          isActive: true
        });
      }
    },
    researchSession: {
      findFirst: async ({ where }: any) => {
        const s = researchSessions.get(where.id);
        if (!s || s.userId !== where.userId) return null;
        return s;
      },
      setMock: (session: any) => researchSessions.set(session.id, session)
    },
    generationJob: {
      findUnique: async ({ where }: any) => {
        if (where.id) {
          const j = jobs.get(where.id);
          return j ? hydrateJob(j) : null;
        }
        if (where.userId_idempotencyKey) {
          const found = Array.from(jobs.values()).find(
            (j) =>
              j.userId === where.userId_idempotencyKey.userId &&
              j.idempotencyKey === where.userId_idempotencyKey.idempotencyKey
          );
          return found ? hydrateJob(found) : null;
        }
        return null;
      },
      findUniqueOrThrow: async ({ where }: any) => {
        const j = jobs.get(where.id);
        if (!j) throw new Error("Job not found");
        return hydrateJob(j);
      },
      findFirst: async ({ where }: any) => {
        const j = jobs.get(where.id);
        if (!j || j.userId !== where.userId) return null;
        return hydrateJob(j);
      },
      create: async ({ data }: any) => {
        const dup = Array.from(jobs.values()).find(
          (j) => j.userId === data.userId && j.idempotencyKey === data.idempotencyKey
        );
        if (dup) {
          const err: any = new Error("Unique constraint");
          err.code = "P2002";
          throw err;
        }
        const job = { id: nextId("job"), retryCount: 0, maxRetries: 2, ...data, createdAt: new Date() };
        jobs.set(job.id, job);
        return job;
      },
      update: async ({ where, data }: any) => {
        const j = jobs.get(where.id);
        if (!j) throw new Error("Not found");
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && "increment" in v) {
            j[k] = (j[k] || 0) + (v as any).increment;
          } else {
            j[k] = v;
          }
        }
        return j;
      },
      delete: async ({ where }: any) => {
        jobs.delete(where.id);
      }
    },
    generatedPost: {
      findUnique: async ({ where }: any) =>
        Array.from(posts.values()).find((p) => p.jobId === where.jobId) || null,
      create: async ({ data }: any) => {
        const p = { id: nextId("post"), isEdited: false, ...data };
        posts.set(p.id, p);
        return p;
      },
      upsert: async ({ where, update, create }: any) => {
        const existing = Array.from(posts.values()).find((p) => p.jobId === where.jobId);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const p = { id: nextId("post"), isEdited: false, ...create };
        posts.set(p.id, p);
        return p;
      }
    },
    generatedImage: {
      aggregate: async ({ where }: any) => {
        const sum = Array.from(images.values())
          .filter((i) => i.userId === where.userId && i.status === where.status)
          .reduce((acc, i) => acc + (i.sizeBytes || 0), 0);
        return { _sum: { sizeBytes: sum } };
      },
      createMany: async ({ data }: any) => {
        for (const item of data) {
          const img = { id: nextId("img"), ...item };
          images.set(img.id, img);
        }
        return { count: data.length };
      },
      findMany: async ({ where }: any) =>
        Array.from(images.values())
          .filter((i) => i.jobId === where.jobId)
          .sort((a, b) => a.variationIndex - b.variationIndex),
      update: async ({ where, data }: any) => {
        const img = images.get(where.id);
        Object.assign(img, data);
        return img;
      }
    },
    generationUsage: {
      create: async ({ data }: any) => {
        usages.push({ id: nextId("use"), ...data });
      }
    },
    webhookNonce: {
      create: async () => ({})
    }
  };

  return client;
}

describe("M3 Free Entitlement Concurrency & Refund Policy", () => {
  it("prevents concurrent free-generation reservations from consuming more than 1 entitlement", async () => {
    const prisma = createMockM3Prisma();
    const entitlement = new EntitlementService(prisma);

    const results = await Promise.allSettled([
      entitlement.reserveForJob("user_1", "job_1"),
      entitlement.reserveForJob("user_1", "job_2"),
      entitlement.reserveForJob("user_1", "job_3"),
      entitlement.reserveForJob("user_1", "job_4"),
      entitlement.reserveForJob("user_1", "job_5")
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1, "Exactly one concurrent request may reserve the free entitlement");
    assert.equal(rejected.length, 4);

    // Refund works while RESERVED, never after CONSUMED
    await entitlement.refundForJob("user_1", (fulfilled[0] as any).value.reservedJobId, "Upstream 502");
    const afterRefund = await entitlement.getOrCreateEntitlement("user_1");
    assert.equal(afterRefund.status, "AVAILABLE");

    await entitlement.reserveForJob("user_1", "job_retry");
    await entitlement.consumeForJob("user_1", "job_retry");

    await assert.rejects(
      () => entitlement.refundForJob("user_1", "job_retry", "Attempt post-success refund"),
      EntitlementError
    );
  });

  it("reconciles expired stale RESERVED leases without refunding active in-lease jobs or completed jobs", async () => {
    const prisma = createMockM3Prisma();
    const entitlement = new EntitlementService(prisma);

    // 1. Create active in-lease job -> must NOT be refunded
    const activeJob = await prisma.generationJob.create({
      data: {
        userId: "user_stale",
        idempotencyKey: "idem_active",
        correlationId: "corr_active",
        executionMode: "PLATFORM_FREE",
        status: "DISPATCHED",
        topic: "Active Job",
        reservedUntil: new Date(Date.now() + 5 * 60 * 1000) // 5m remaining
      }
    });
    await entitlement.reserveForJob("user_stale", activeJob.id);
    const activeCheck = await entitlement.getOrCreateEntitlement("user_stale");
    assert.equal(activeCheck.status, "RESERVED");
    assert.equal(activeCheck.reservedJobId, activeJob.id);

    // 2. Expire lease -> reconcileStaleReservation marks job FAILED and refunds entitlement to AVAILABLE
    await prisma.generationJob.update({
      where: { id: activeJob.id },
      data: { reservedUntil: new Date(Date.now() - 60 * 1000) }
    });
    const reconciled = await entitlement.getOrCreateEntitlement("user_stale");
    assert.equal(reconciled.status, "AVAILABLE");
    assert.equal(reconciled.reservedJobId, null);
    const updatedJob = await prisma.generationJob.findUnique({ where: { id: activeJob.id } });
    assert.equal(updatedJob.status, "FAILED");

    // 3. Catch-up: COMPLETED job with RESERVED entitlement reconciles to CONSUMED
    const doneJob = await prisma.generationJob.create({
      data: {
        userId: "user_stale",
        idempotencyKey: "idem_done",
        correlationId: "corr_done",
        executionMode: "PLATFORM_FREE",
        status: "DISPATCHED",
        topic: "Done Job",
        reservedUntil: new Date(Date.now() + 60 * 1000)
      }
    });
    await entitlement.reserveForJob("user_stale", doneJob.id);
    await prisma.generationJob.update({
      where: { id: doneJob.id },
      data: { status: "COMPLETED", completedAt: new Date() }
    });
    const caughtUp = await entitlement.getOrCreateEntitlement("user_stale");
    assert.equal(caughtUp.status, "CONSUMED");
  });
});

describe("M3 GenerationService: BYOK, Idempotency, Partial Failure, Retry & Tenant Isolation", () => {
  it("executes BYOK generation (1 post + 2 images), deduplicates idempotencyKey, and recovers partial failure via retry", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "m3-gen-test-"));
    try {
      const prisma = createMockM3Prisma();
      prisma.providerConnection.setMock("user_a", "OPENAI", "sk-openai-mock-key-123456");
      prisma.providerConnection.setMock("user_a", "GEMINI", "AIza-gemini-mock-key-123456");

      let imageCallCount = 0;
      const service = new GenerationService({
        prisma,
        storageService: new StorageService({ s3Config: null, allowLocalFallback: true, localDevDir: tmpDir }),
        entitlementService: new EntitlementService(prisma),
        nonceService: new NonceService(prisma),
        openAiAdapter: new OpenAiTextAdapter({
          maxRetries: 0,
          fetchFn: async () =>
            new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        title: "Deterministic AI Pipelines",
                        body: "Build reliable multi-step AI pipelines with strict schema checks.",
                        hashtags: ["AI", "Engineering"],
                        imagePrompt1: "Prompt 1",
                        imagePrompt2: "Prompt 2"
                      })
                    }
                  }
                ]
              }),
              { status: 200 }
            )
        }),
        geminiAdapter: new GeminiImageAdapter({
          maxRetries: 0,
          fetchFn: async () => {
            imageCallCount++;
            if (imageCallCount === 2) {
              // Fail variation 2 on initial run -> PARTIAL_FAILED
              return new Response("{}", { status: 503 });
            }
            return new Response(
              JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [{ inlineData: { mimeType: "image/png", data: VALID_PNG_1X1.toString("base64") } }]
                    }
                  }
                ]
              }),
              { status: 200 }
            );
          }
        })
      });

      const first = await service.createAndExecuteGeneration({
        userId: "user_a",
        topic: "Deterministic AI Pipelines",
        executionMode: "BYOK",
        idempotencyKey: "idem_key_001"
      });
      assert.equal(first.deduplicated, false);
      assert.equal(first.job.status, "PARTIAL_FAILED");
      assert.equal(first.job.post.title, "Deterministic AI Pipelines");
      assert.equal(first.job.images[0].status, "READY");
      assert.equal(first.job.images[1].status, "FAILED");

      // Idempotent duplicate returns existing job without calling adapters again
      const dup = await service.createAndExecuteGeneration({
        userId: "user_a",
        topic: "Deterministic AI Pipelines",
        executionMode: "BYOK",
        idempotencyKey: "idem_key_001"
      });
      assert.equal(dup.deduplicated, true);
      assert.equal(dup.job.id, first.job.id);
      assert.equal(imageCallCount, 2);

      // Retry recovers ONLY variation 2 and preserves post -> COMPLETED
      const retried = await service.retryJob("user_a", first.job.id);
      assert.equal(retried.status, "COMPLETED");
      assert.equal(retried.images[0].status, "READY");
      assert.equal(retried.images[1].status, "READY");
      assert.equal(imageCallCount, 3);

      // Cross-user retry/refund blocked (404)
      await assert.rejects(() => service.retryJob("user_b", first.job.id), /not found/i);
      await assert.rejects(() => service.abandonAndRefundJob("user_b", first.job.id), /not found/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("explains missing BYOK provider credentials before creating a job", async () => {
    const prisma = createMockM3Prisma();
    prisma.providerConnection.setMock("user_a", "OPENAI", "sk-openai-only-123456");
    const service = new GenerationService({
      prisma,
      storageService: new StorageService({ s3Config: null, allowLocalFallback: true }),
      entitlementService: new EntitlementService(prisma),
      nonceService: new NonceService(prisma)
    });

    await assert.rejects(
      () =>
        service.createAndExecuteGeneration({
          userId: "user_a",
          topic: "Missing Gemini Key",
          executionMode: "BYOK",
          idempotencyKey: "idem_missing_gemini"
        }),
      /Missing active BYOK provider credentials for: GEMINI/
    );
  });
});

describe("M3 Express API Security, Validation & Callback Boundaries", () => {
  const userToken = jwt.sign({}, process.env.JWT_SECRET!, { subject: "user-m3-test", expiresIn: "1h" });

  it("rejects unauthenticated access to M3 endpoints with HTTP 401", async () => {
    assert.equal((await request(app).get("/api/entitlement")).status, 401);
    assert.equal((await request(app).get("/api/providers")).status, 401);
    assert.equal((await request(app).post("/api/generations").send({})).status, 401);
    assert.equal((await request(app).get("/api/generations")).status, 401);
    assert.equal((await request(app).patch("/api/generations/job1/draft").send({})).status, 401);
    assert.equal((await request(app).get("/api/images/img1")).status, 401);
  });

  it("validates provider names, key length, and generation payload bounds", async () => {
    const badProv = await request(app)
      .put("/api/providers/ANTHROPIC")
      .set("Authorization", `Bearer ${userToken}`)
      .send({ apiKey: "sk-ant-123456789012" });
    assert.equal(badProv.status, 400);

    const shortKey = await request(app)
      .put("/api/providers/OPENAI")
      .set("Authorization", `Bearer ${userToken}`)
      .send({ apiKey: "short" });
    assert.equal(shortKey.status, 400);

    const missingTopic = await request(app)
      .post("/api/generations")
      .set("Authorization", `Bearer ${userToken}`)
      .send({ executionMode: "BYOK", idempotencyKey: "idem_12345678" });
    assert.equal(missingTopic.status, 400);
  });

  it("rejects malformed or unsigned M3 generation callbacks on /api/webhooks/n8n/callback", async () => {
    const unsigned = await request(app)
      .post("/api/webhooks/n8n/callback")
      .send({ event: "generation.completed", jobId: "job_123" });
    assert.equal(unsigned.status, 401);

    const rawBody = JSON.stringify({ event: "generation.completed", jobId: "job_123" });
    const signed = signWebhookPayload(rawBody, process.env.N8N_WEBHOOK_SECRET!);
    const tampered = await request(app)
      .post("/api/webhooks/n8n/callback")
      .set("x-signature-sha256", signed.headers["x-signature-sha256"])
      .set("x-request-timestamp", signed.headers["x-request-timestamp"])
      .set("x-nonce", signed.headers["x-nonce"])
      .send(JSON.stringify({ event: "generation.completed", jobId: "job_tampered" }));
    assert.equal(tampered.status, 401);
  });
});

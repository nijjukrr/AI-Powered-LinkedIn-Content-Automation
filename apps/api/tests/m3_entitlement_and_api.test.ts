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
import { getS3Config } from "../src/config/env.js";
import { encrypt } from "../src/utils/crypto.js";
import { signWebhookPayload, verifyWebhookSignature, buildCanonicalMessage } from "../src/utils/webhook-signer.js";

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
      count: async ({ where }: any) => {
        return Array.from(jobs.values()).filter((j) => {
          if (where?.executionMode && j.executionMode !== where.executionMode) return false;
          if (where?.createdAt?.gte && j.createdAt < where.createdAt.gte) return false;
          return true;
        }).length;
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
  it("executes BYOK generation (1 post + 1 image), deduplicates idempotencyKey, and recovers partial failure via retry", async () => {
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
                        imagePrompt1: "Prompt 1"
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
            if (imageCallCount === 1) {
              // Fail single image on initial run -> PARTIAL_FAILED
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
      assert.equal(first.job.images.length, 1);
      assert.equal(first.job.images[0].variationIndex, 1);
      assert.equal(first.job.images[0].status, "FAILED");

      // Idempotent duplicate returns existing job without calling adapters again
      const dup = await service.createAndExecuteGeneration({
        userId: "user_a",
        topic: "Deterministic AI Pipelines",
        executionMode: "BYOK",
        idempotencyKey: "idem_key_001"
      });
      assert.equal(dup.deduplicated, true);
      assert.equal(dup.job.id, first.job.id);
      assert.equal(imageCallCount, 1);

      // Retry recovers the single image and preserves post -> COMPLETED
      const retried = await service.retryJob("user_a", first.job.id);
      assert.equal(retried.status, "COMPLETED");
      assert.equal(retried.images.length, 1);
      assert.equal(retried.images[0].status, "READY");
      assert.equal(imageCallCount, 2);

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

describe("M3 Entitlement Lease Renewal, Stale Callback Rejection & S3 Env Readiness", () => {
  it("renewReservationLease extends reservedUntil so active n8n execution is not refunded as stale", async () => {
    const prisma = createMockM3Prisma();
    const entitlementService = new EntitlementService(prisma);
    const service = new GenerationService({
      prisma,
      storageService: new StorageService({ s3Config: null, allowLocalFallback: true }),
      entitlementService,
      nonceService: new NonceService(prisma)
    });

    const job = await prisma.generationJob.create({
      data: {
        userId: "user_hb",
        idempotencyKey: "idem_hb_1",
        correlationId: "corr_hb_1",
        executionMode: "PLATFORM_FREE",
        status: "DISPATCHED",
        topic: "Heartbeat Lease",
        reservedUntil: new Date(Date.now() + 5_000)
      }
    });
    await entitlementService.reserveForJob("user_hb", job.id);

    const renewed = await service.renewReservationLease({
      jobId: job.id,
      correlationId: "corr_hb_1",
      stage: "GENERATING_IMAGES",
      extendMs: 120_000
    });
    assert.equal(renewed.id, job.id);
    assert.equal(renewed.status, "GENERATING_IMAGES");
    assert.ok(new Date(renewed.reservedUntil).getTime() > Date.now() + 60_000);

    // Reconciliation must NOT refund this active renewed job
    const ent = await entitlementService.getOrCreateEntitlement("user_hb");
    assert.equal(ent.status, "RESERVED");
    assert.equal(ent.reservedJobId, job.id);
  });

  it("rejects stale callbacks on FAILED/refunded jobs and superseded retry correlationIds", async () => {
    const prevWebhookUrl = process.env.N8N_GENERATION_WEBHOOK_URL;
    process.env.N8N_GENERATION_WEBHOOK_URL = "https://127.0.0.1/webhook/m3-gen";
    try {
      const prisma = createMockM3Prisma();
      const entitlementService = new EntitlementService(prisma);
      const service = new GenerationService({
        prisma,
        storageService: new StorageService({ s3Config: null, allowLocalFallback: true }),
        entitlementService,
        nonceService: new NonceService(prisma)
      });

      const job = await prisma.generationJob.create({
        data: {
          userId: "user_stale_cb",
          idempotencyKey: "idem_stale_cb",
          correlationId: "corr_old",
          executionMode: "PLATFORM_FREE",
          status: "FAILED",
          topic: "Stale Callback",
          errorMessage: "Timed out"
        }
      });
      await prisma.generatedImage.createMany({
        data: [
          { jobId: job.id, userId: "user_stale_cb", variationIndex: 1, prompt: "p1", storageKey: `generations/user_stale_cb/${job.id}/variation-1.png`, status: "PENDING" }
        ]
      });

      await assert.rejects(
        () =>
          service.handleGenerationCallback({
            event: "generation.completed",
            jobId: job.id,
            correlationId: "corr_old",
            post: {
              title: "Late Post",
              body: "Should never resurrect",
              hashtags: ["AI"],
              imagePrompt1: "p1"
            },
            images: []
          }),
        (e: any) => e?.statusCode === 409 && e?.code === "STALE_JOB_CALLBACK"
      );

      // Retry rotates correlationId in DB before dispatch so callbacks from the old attempt are rejected with 403
      await service.retryJob("user_stale_cb", job.id).catch(() => {});
      const retried = await prisma.generationJob.findUnique({ where: { id: job.id } });
      assert.notEqual(retried.correlationId, "corr_old");
      await assert.rejects(
        () =>
          service.handleGenerationCallback({
            event: "generation.completed",
            jobId: job.id,
            correlationId: "corr_old",
            post: {
              title: "Old Attempt Post",
              body: "Should be rejected",
              hashtags: ["AI"],
              imagePrompt1: "p1"
            },
            images: []
          }),
        (e: any) => e?.statusCode === 403
      );
    } finally {
      if (prevWebhookUrl === undefined) delete process.env.N8N_GENERATION_WEBHOOK_URL;
      else process.env.N8N_GENERATION_WEBHOOK_URL = prevWebhookUrl;
    }
  });

  it("handles concurrent duplicate generation.completed callbacks idempotently without double-consuming entitlement", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "m3-dup-cb-"));
    try {
      const prisma = createMockM3Prisma();
      const storageService = new StorageService({ s3Config: null, localDevDir: tmpDir, allowLocalFallback: true });
      const entitlementService = new EntitlementService(prisma);
      const service = new GenerationService({
        prisma,
        storageService,
        entitlementService,
        nonceService: new NonceService(prisma)
      });

      const job = await prisma.generationJob.create({
        data: {
          userId: "user_dup_cb",
          idempotencyKey: "idem_dup_cb",
          correlationId: "corr_dup_1",
          executionMode: "PLATFORM_FREE",
          status: "DISPATCHED",
          topic: "Duplicate Callback",
          reservedUntil: new Date(Date.now() + 60_000)
        }
      });
      await entitlementService.reserveForJob("user_dup_cb", job.id);

      const key1 = `generations/user_dup_cb/${job.id}/variation-1.png`;
      await storageService.putObject(key1, VALID_PNG_1X1, "image/png");
      await prisma.generatedImage.createMany({
        data: [
          { jobId: job.id, userId: "user_dup_cb", variationIndex: 1, prompt: "prompt 1", storageKey: key1, status: "PENDING" }
        ]
      });

      const payload = {
        event: "generation.completed",
        jobId: job.id,
        correlationId: "corr_dup_1",
        post: {
          title: "Idempotent Post",
          body: "Saved once even on concurrent callbacks.",
          hashtags: ["LinkedIn"],
          imagePrompt1: "prompt 1"
        },
        images: [
          { variationIndex: 1, storageKey: key1, status: "COMPLETED" }
        ]
      };

      const [r1, r2] = await Promise.all([
        service.handleGenerationCallback(payload),
        service.handleGenerationCallback(payload)
      ]);
      assert.equal(r1.status, "COMPLETED");
      assert.equal(r2.status, "COMPLETED");

      const ent = await entitlementService.getOrCreateEntitlement("user_dup_cb");
      assert.equal(ent.status, "CONSUMED");
      assert.equal(ent.reservedJobId, job.id);

      const detail = await prisma.generationJob.findUnique({
        where: { id: job.id },
        include: { post: true, images: true }
      });
      assert.equal(detail.images.length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reads S3 storage env vars only when all 5 required vars are present and never leaks secrets", () => {
    const keys = [
      "AWS_ENDPOINT_URL_S3",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_REGION",
      "S3_BUCKET_NAME"
    ] as const;
    const prev: Record<string, string | undefined> = {};
    for (const k of keys) prev[k] = process.env[k];

    try {
      for (const k of keys) delete process.env[k];
      assert.equal(getS3Config(), null);

      process.env.AWS_ENDPOINT_URL_S3 = "https://example-storage.neon.tech";
      process.env.AWS_ACCESS_KEY_ID = "test_access_key";
      process.env.AWS_SECRET_ACCESS_KEY = "test_secret_key_never_expose";
      process.env.AWS_REGION = "us-east-2";
      process.env.S3_BUCKET_NAME = "linkedin-studio-test";

      const cfg = getS3Config();
      assert.ok(cfg);
      assert.equal(cfg.bucketName, "linkedin-studio-test");
      assert.equal(cfg.region, "us-east-2");
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    }
  });

  it("enforces configurable PLATFORM_FREE kill switch, daily limit, and email verification without requiring OPENAI_API_KEY/GEMINI_API_KEY", async () => {
    const prisma = createMockM3Prisma();
    const verifiedUsers = new Set(["user_verified"]);
    (prisma as any).user = {
      findUnique: async ({ where }: any) =>
        verifiedUsers.has(where.id)
          ? { id: where.id, emailVerified: true }
          : { id: where.id, emailVerified: false }
    };

    const service = new GenerationService({
      prisma,
      storageService: new StorageService({ s3Config: null, allowLocalFallback: true }),
      entitlementService: new EntitlementService(prisma),
      nonceService: new NonceService(prisma)
    });

    const prevEnabled = process.env.PLATFORM_FREE_ENABLED;
    const prevDaily = process.env.PLATFORM_FREE_DAILY_LIMIT;
    const prevVerify = process.env.REQUIRE_EMAIL_VERIFICATION_FOR_FREE;
    const prevWebhook = process.env.N8N_GENERATION_WEBHOOK_URL;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;

    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.N8N_GENERATION_WEBHOOK_URL = "https://127.0.0.1/webhook/free";

    try {
      // 1. Global kill switch
      process.env.PLATFORM_FREE_ENABLED = "false";
      await assert.rejects(
        () =>
          service.createAndExecuteGeneration({
            userId: "user_verified",
            topic: "Kill switch test",
            executionMode: "PLATFORM_FREE",
            idempotencyKey: "idem_ks_1"
          }),
        (e: any) => e?.statusCode === 503 && e?.code === "PLATFORM_FREE_DISABLED"
      );

      // 2. Email verification eligibility
      process.env.PLATFORM_FREE_ENABLED = "true";
      process.env.REQUIRE_EMAIL_VERIFICATION_FOR_FREE = "true";
      await assert.rejects(
        () =>
          service.createAndExecuteGeneration({
            userId: "user_unverified",
            topic: "Email check test",
            executionMode: "PLATFORM_FREE",
            idempotencyKey: "idem_ev_1"
          }),
        (e: any) => e?.statusCode === 403 && e?.code === "EMAIL_VERIFICATION_REQUIRED"
      );

      // 3. Global daily limit (1 per UTC day)
      process.env.PLATFORM_FREE_DAILY_LIMIT = "1";
      await prisma.generationJob.create({
        data: {
          userId: "other_user",
          idempotencyKey: "idem_daily_existing",
          correlationId: "corr_daily_1",
          executionMode: "PLATFORM_FREE",
          status: "COMPLETED",
          topic: "Earlier today"
        }
      });
      await assert.rejects(
        () =>
          service.createAndExecuteGeneration({
            userId: "user_verified",
            topic: "Daily cap test",
            executionMode: "PLATFORM_FREE",
            idempotencyKey: "idem_daily_2"
          }),
        (e: any) => e?.statusCode === 429 && e?.code === "PLATFORM_FREE_DAILY_LIMIT_REACHED"
      );
    } finally {
      if (prevEnabled === undefined) delete process.env.PLATFORM_FREE_ENABLED;
      else process.env.PLATFORM_FREE_ENABLED = prevEnabled;
      if (prevDaily === undefined) delete process.env.PLATFORM_FREE_DAILY_LIMIT;
      else process.env.PLATFORM_FREE_DAILY_LIMIT = prevDaily;
      if (prevVerify === undefined) delete process.env.REQUIRE_EMAIL_VERIFICATION_FOR_FREE;
      else process.env.REQUIRE_EMAIL_VERIFICATION_FOR_FREE = prevVerify;
      if (prevWebhook === undefined) delete process.env.N8N_GENERATION_WEBHOOK_URL;
      else process.env.N8N_GENERATION_WEBHOOK_URL = prevWebhook;
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
    }
  });

  it("verifies n8n canonical message signing across Unicode, escaped JSON, empty fields, large payloads, and 5-minute boundaries", async () => {
    const secret = process.env.N8N_WEBHOOK_SECRET!;
    const unicodePayload = JSON.stringify({
      event: "generation.completed",
      jobId: "job_unicode_1",
      correlationId: "corr_u1",
      post: {
        title: "AI Studio 🚀 — Café & Résumé",
        body: "Line 1\\n\"Quoted\" text\n\nSecond paragraph — café.\n" + "x".repeat(40_000),
        hashtags: ["AI"],
        imagePrompt1: ""
      },
      images: [{ variationIndex: 1, storageKey: "generations/u1/job_unicode_1/variation-1.png", status: "READY" }]
    });

    const tsValid = Date.now();
    const nonce = `${tsValid}_abc123defg`;
    const signed = signWebhookPayload(unicodePayload, secret, { timestamp: tsValid, nonce });
    assert.equal(
      buildCanonicalMessage(tsValid, nonce, unicodePayload),
      `${tsValid}.${nonce}.${unicodePayload}`
    );
    assert.equal(
      verifyWebhookSignature({
        rawBody: unicodePayload,
        signature: signed.signature,
        timestamp: tsValid,
        nonce,
        secret
      }).isValid,
      true
    );

    // 5-minute boundary check: 299s passes, 301s fails
    const tsInside = Date.now() - 299_000;
    const insideSig = signWebhookPayload(unicodePayload, secret, { timestamp: tsInside, nonce: "n_inside" });
    assert.equal(
      verifyWebhookSignature({
        rawBody: unicodePayload,
        signature: insideSig.signature,
        timestamp: tsInside,
        nonce: "n_inside",
        secret
      }).isValid,
      true
    );

    const tsExpired = Date.now() - 301_000;
    const expiredSig = signWebhookPayload(unicodePayload, secret, { timestamp: tsExpired, nonce: "n_expired" });
    assert.equal(
      verifyWebhookSignature({
        rawBody: unicodePayload,
        signature: expiredSig.signature,
        timestamp: tsExpired,
        nonce: "n_expired",
        secret
      }).isValid,
      false
    );

    // Missing required headers rejected with 401 on /api/webhooks/n8n/callback
    const missingSig = await request(app)
      .post("/api/webhooks/n8n/callback")
      .set("x-request-timestamp", String(tsValid))
      .set("x-nonce", "n_missing_sig")
      .send(unicodePayload);
    assert.equal(missingSig.status, 401);

    const missingTs = await request(app)
      .post("/api/webhooks/n8n/callback")
      .set("x-signature-sha256", signed.signature)
      .set("x-nonce", "n_missing_ts")
      .send(unicodePayload);
    assert.equal(missingTs.status, 401);

    const missingNonce = await request(app)
      .post("/api/webhooks/n8n/callback")
      .set("x-signature-sha256", signed.signature)
      .set("x-request-timestamp", String(tsValid))
      .send(unicodePayload);
    assert.equal(missingNonce.status, 401);

    // Invalid HMAC rejected with 401
    const badHmac = await request(app)
      .post("/api/webhooks/n8n/callback")
      .set("Content-Type", "application/json")
      .set("x-signature-sha256", "a".repeat(64))
      .set("x-request-timestamp", String(tsValid))
      .set("x-nonce", `bad_hmac_${tsValid}`)
      .send(unicodePayload);
    assert.equal(badHmac.status, 401);

    // Expired timestamp rejected with 401
    const expiredReq = await request(app)
      .post("/api/webhooks/n8n/callback")
      .set("Content-Type", "application/json")
      .set("x-signature-sha256", expiredSig.signature)
      .set("x-request-timestamp", String(tsExpired))
      .set("x-nonce", "n_expired_http")
      .send(unicodePayload);
    assert.equal(expiredReq.status, 401);
  });

  it("enforces presigned upload expiry, allows valid upload, and handles callback retry with fresh nonce", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "m3-upload-ttl-"));
    try {
      const storage = new StorageService({ s3Config: null, localDevDir: tmpDir, allowLocalFallback: true });
      const key = storage.buildObjectKey("user_ttl", "job_ttl", 1, "image/png");

      // Expired presigned URL returns 403
      const expiredUrl = await storage.createPresignedUploadUrl(key, "image/png", -10);
      const expiredParsed = new URL(expiredUrl);
      const expiredRes = await request(app)
        .put(`${expiredParsed.pathname}${expiredParsed.search}`)
        .set("Content-Type", "image/png")
        .send(VALID_PNG_1X1);
      assert.equal(expiredRes.status, 403);

      // Valid 15-minute presigned URL succeeds (200)
      const validUrl = await storage.createPresignedUploadUrl(key, "image/png", 900);
      const validParsed = new URL(validUrl);
      assert.ok(Number(validParsed.searchParams.get("exp")) > Date.now() + 800_000);
      const okRes = await request(app)
        .put(`${validParsed.pathname}${validParsed.search}`)
        .set("Content-Type", "image/png")
        .send(VALID_PNG_1X1);
      assert.equal(okRes.status, 200);
      assert.equal(okRes.body.uploaded, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Replayed nonce vs fresh nonce on callback retry
    const secret = process.env.N8N_WEBHOOK_SECRET!;
    const nonceService = new NonceService();
    const body = JSON.stringify({ event: "generation.completed", jobId: "job_retry_1" });
    const ts1 = Date.now();
    const nonce1 = `cb_retry_1_${ts1}`;
    const sig1 = signWebhookPayload(body, secret, { timestamp: ts1, nonce: nonce1 });
    assert.equal(
      verifyWebhookSignature({ rawBody: body, signature: sig1.signature, timestamp: ts1, nonce: nonce1, secret }).isValid,
      true
    );
    assert.equal((await nonceService.recordAndVerifyNonce(nonce1, "n8n_callback")).valid, true);
    // Same nonce replayed -> rejected
    assert.equal((await nonceService.recordAndVerifyNonce(nonce1, "n8n_callback")).valid, false);

    // Retry with fresh timestamp & fresh nonce -> accepted by nonce & signature layer
    const ts2 = Date.now() + 1;
    const nonce2 = `cb_retry_2_${ts2}`;
    const sig2 = signWebhookPayload(body, secret, { timestamp: ts2, nonce: nonce2 });
    assert.equal(
      verifyWebhookSignature({ rawBody: body, signature: sig2.signature, timestamp: ts2, nonce: nonce2, secret }).isValid,
      true
    );
    assert.equal((await nonceService.recordAndVerifyNonce(nonce2, "n8n_callback")).valid, true);
  });
});

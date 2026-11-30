import crypto from "node:crypto";
import type { PrismaClient, AiProvider, ExecutionMode, GenerationJobStatus } from "@prisma/client";
import { decrypt } from "../utils/crypto.js";
import { signWebhookPayload } from "../utils/webhook-signer.js";
import { safeFetch, validateOutboundUrl, SSRFProtectionError } from "../utils/ssrf.js";
import {
  getGenerationWebhookConfig,
  getPublicApiBaseUrl,
  getOpenAiTextModel,
  getGeminiImageModel,
  isPlatformFreeEnabled,
  getPlatformFreeDailyLimit,
  getPlatformFreeMaxTotal,
  isEmailVerificationRequiredForFree,
  isProduction
} from "../config/env.js";
import { NonceService } from "./nonce-service.js";
import { EntitlementService, EntitlementError } from "./entitlement-service.js";
import { buildGenerationPrompts, validateGeneratedPostPayload } from "./prompt-builder.js";
import { OpenAiTextAdapter, GeminiImageAdapter, AiProviderError } from "./ai-provider-adapters.js";
import { StorageService, USER_IMAGE_QUOTA_BYTES, PRESIGNED_UPLOAD_TTL_SECONDS } from "./storage-service.js";

export class GenerationError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code?: string
  ) {
    super(message);
    this.name = "GenerationError";
  }
}

export interface CreateGenerationInput {
  userId: string;
  topic?: string;
  researchSessionId?: string;
  audience?: string;
  tone?: string;
  executionMode: ExecutionMode;
  idempotencyKey: string;
}

export interface GenerationServiceDeps {
  prisma: PrismaClient;
  storageService: StorageService;
  entitlementService: EntitlementService;
  nonceService: NonceService;
  openAiAdapter?: OpenAiTextAdapter;
  geminiAdapter?: GeminiImageAdapter;
}

export class GenerationService {
  private readonly prisma: PrismaClient;
  private readonly storage: StorageService;
  private readonly entitlement: EntitlementService;
  private readonly nonceService: NonceService;
  private readonly openAi: OpenAiTextAdapter;
  private readonly gemini: GeminiImageAdapter;

  constructor(deps: GenerationServiceDeps) {
    this.prisma = deps.prisma;
    this.storage = deps.storageService;
    this.entitlement = deps.entitlementService;
    this.nonceService = deps.nonceService;
    this.openAi = deps.openAiAdapter ?? new OpenAiTextAdapter();
    this.gemini = deps.geminiAdapter ?? new GeminiImageAdapter();
  }

  async createAndExecuteGeneration(input: CreateGenerationInput) {
    // 1. Idempotency check (atomic per-user [userId, idempotencyKey])
    const existing = await this.prisma.generationJob.findUnique({
      where: {
        userId_idempotencyKey: {
          userId: input.userId,
          idempotencyKey: input.idempotencyKey
        }
      },
      include: { post: true, images: { orderBy: { variationIndex: "asc" } }, usages: true }
    });
    if (existing) {
      return { job: existing, deduplicated: true };
    }

    // 2. Validate research session ownership if supplied
    let researchContext: {
      topic: string;
      summary: string | null;
      sources: Array<{
        title: string | null;
        url: string;
        siteName: string | null;
        snippet: string | null;
        extractedContent: string | null;
      }>;
    } | null = null;

    if (input.researchSessionId) {
      const session = await this.prisma.researchSession.findFirst({
        where: { id: input.researchSessionId, userId: input.userId },
        include: { sources: true }
      });
      if (!session) {
        throw new GenerationError("Research session not found", 404, "RESEARCH_NOT_FOUND");
      }
      if (session.status !== "COMPLETED") {
        throw new GenerationError(
          `Research session must be COMPLETED before generating content (current: ${session.status})`,
          400,
          "RESEARCH_NOT_COMPLETED"
        );
      }
      researchContext = {
        topic: session.topic,
        summary: session.summary,
        sources: session.sources
      };
    }

    const effectiveTopic = (input.topic?.trim() || researchContext?.topic || "").trim();
    if (effectiveTopic.length < 2) {
      throw new GenerationError("Provide a topic (at least 2 characters) or a completed research session", 400);
    }

    // 3. Enforce per-user image storage quota
    const quotaAgg = await this.prisma.generatedImage.aggregate({
      where: { userId: input.userId, status: "READY" },
      _sum: { sizeBytes: true }
    });
    if ((quotaAgg._sum.sizeBytes ?? 0) >= USER_IMAGE_QUOTA_BYTES) {
      throw new GenerationError("User image storage quota exceeded", 413, "STORAGE_QUOTA_EXCEEDED");
    }

    // 4. Pre-validate mode-specific requirements before creating DB records
    let decryptedOpenAiKey: string | null = null;
    let decryptedGeminiKey: string | null = null;
    let webhookConfig: { webhookUrl: string; webhookSecret: string } | null = null;

    if (input.executionMode === "BYOK") {
      const connections = await this.prisma.providerConnection.findMany({
        where: { userId: input.userId, isActive: true }
      });
      const openAiConn = connections.find((c) => c.provider === "OPENAI");
      const geminiConn = connections.find((c) => c.provider === "GEMINI");

      const missing: string[] = [];
      if (!openAiConn) missing.push("OPENAI");
      if (!geminiConn) missing.push("GEMINI");
      if (missing.length > 0) {
        throw new GenerationError(
          `Missing active BYOK provider credentials for: ${missing.join(", ")}. Configure your API keys in Provider Settings before generating.`,
          400,
          "MISSING_BYOK_CREDENTIALS"
        );
      }

      decryptedOpenAiKey = decrypt(openAiConn!.encryptedApiKey);
      decryptedGeminiKey = decrypt(geminiConn!.encryptedApiKey);
    } else {
      // PLATFORM_FREE: enforce global kill switch, email verification (when enabled), daily cap, and fail-closed webhook/SSRF
      if (!isPlatformFreeEnabled()) {
        throw new GenerationError(
          "Platform-funded free generation is currently disabled",
          503,
          "PLATFORM_FREE_DISABLED"
        );
      }
      if (isEmailVerificationRequiredForFree()) {
        const userRecord = await (this.prisma as any).user?.findUnique?.({ where: { id: input.userId } });
        const verified = Boolean(userRecord && (userRecord.emailVerified === true || userRecord.emailVerifiedAt != null));
        if (!verified) {
          throw new GenerationError(
            "Verified email is required before using platform-funded free generation",
            403,
            "EMAIL_VERIFICATION_REQUIRED"
          );
        }
      }
      const dailyLimit = getPlatformFreeDailyLimit();
      if (dailyLimit !== null && typeof this.prisma.generationJob?.count === "function") {
        const startOfUtcDay = new Date();
        startOfUtcDay.setUTCHours(0, 0, 0, 0);
        const todayCount = await this.prisma.generationJob.count({
          where: {
            executionMode: "PLATFORM_FREE",
            createdAt: { gte: startOfUtcDay }
          }
        });
        if (todayCount >= dailyLimit) {
          throw new GenerationError(
            "Global daily free-generation limit reached. Please use BYOK or try again tomorrow.",
            429,
            "PLATFORM_FREE_DAILY_LIMIT_REACHED"
          );
        }
      }
      const maxTotal = getPlatformFreeMaxTotal();
      if (maxTotal !== null && typeof this.prisma.generationJob?.count === "function") {
        const totalCount = await this.prisma.generationJob.count({
          where: { executionMode: "PLATFORM_FREE" }
        });
        if (totalCount >= maxTotal) {
          throw new GenerationError(
            "Global platform free-generation capacity reached. Please use BYOK.",
            429,
            "PLATFORM_FREE_MAX_TOTAL_REACHED"
          );
        }
      }

      try {
        webhookConfig = getGenerationWebhookConfig();
      } catch {
        throw new GenerationError(
          "Platform-funded generation webhook is not configured on the server",
          503,
          "WEBHOOK_UNCONFIGURED"
        );
      }
      const urlCheck = await validateOutboundUrl(webhookConfig.webhookUrl, {
        allowLocalhostInDev: !isProduction()
      });
      if (!urlCheck.isValid) {
        throw new GenerationError(
          "Platform generation webhook destination is prohibited by SSRF policy",
          503,
          "WEBHOOK_SSRF_BLOCKED"
        );
      }
    }

    // 5. Create GenerationJob + pre-allocated 2 image variation records
    const correlationId = crypto.randomUUID();
    let job;
    try {
      job = await this.prisma.generationJob.create({
        data: {
          userId: input.userId,
          researchSessionId: input.researchSessionId ?? null,
          idempotencyKey: input.idempotencyKey,
          correlationId,
          executionMode: input.executionMode,
          status: "PENDING",
          topic: effectiveTopic,
          audience: input.audience?.trim() || null,
          tone: input.tone?.trim() || null,
          reservedUntil:
            input.executionMode === "PLATFORM_FREE"
              ? new Date(Date.now() + 10 * 60 * 1000)
              : null
        }
      });
    } catch (err: any) {
      // Race on [userId, idempotencyKey]
      if (err?.code === "P2002") {
        const raced = await this.prisma.generationJob.findUnique({
          where: {
            userId_idempotencyKey: {
              userId: input.userId,
              idempotencyKey: input.idempotencyKey
            }
          },
          include: { post: true, images: { orderBy: { variationIndex: "asc" } }, usages: true }
        });
        if (raced) return { job: raced, deduplicated: true };
      }
      throw err;
    }

    const image1Key = this.storage.buildObjectKey(input.userId, job.id, 1, "image/png");

    await this.prisma.generatedImage.createMany({
      data: [
        {
          jobId: job.id,
          userId: input.userId,
          variationIndex: 1,
          storageKey: image1Key,
          mimeType: "image/png",
          status: "PENDING"
        }
      ]
    });

    const prompts = buildGenerationPrompts({
      topic: effectiveTopic,
      audience: input.audience,
      tone: input.tone,
      research: researchContext
    });

    // 6. Execute chosen path
    if (input.executionMode === "PLATFORM_FREE") {
      try {
        await this.entitlement.reserveForJob(input.userId, job.id);
      } catch (err) {
        // Clean up unstarted job + image rows on reservation failure
        await this.prisma.generationJob.delete({ where: { id: job.id } }).catch(() => {});
        throw err;
      }

      try {
        await this.dispatchPlatformFreeJob(
          job.id,
          correlationId,
          {
            topic: effectiveTopic,
            audience: input.audience?.trim() || null,
            tone: input.tone?.trim() || null
          },
          prompts,
          image1Key,
          webhookConfig!
        );
      } catch (err: any) {
        await this.entitlement.refundForJob(input.userId, job.id, err?.message || "Webhook dispatch failed").catch(() => {});
        await this.prisma.generationJob.update({
          where: { id: job.id },
          data: { status: "FAILED", errorMessage: err?.message || "Failed to dispatch generation workflow" }
        });
        throw err;
      }
    } else {
      await this.executeByokJob(job.id, input.userId, prompts, decryptedOpenAiKey!, decryptedGeminiKey!);
    }

    const hydrated = await this.prisma.generationJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { post: true, images: { orderBy: { variationIndex: "asc" } }, usages: true }
    });
    return { job: hydrated, deduplicated: false };
  }

  private async dispatchPlatformFreeJob(
    jobId: string,
    correlationId: string,
    meta: { topic: string; audience: string | null; tone: string | null },
    prompts: { systemPrompt: string; userPrompt: string },
    image1Key: string,
    webhookConfig: { webhookUrl: string; webhookSecret: string }
  ) {
    const uploadUrl1 = await this.storage.createPresignedUploadUrl(
      image1Key,
      "image/png",
      PRESIGNED_UPLOAD_TTL_SECONDS
    );

    const rawPayload = JSON.stringify({
      source: "linkedin-studio",
      event: "generation.requested",
      jobId,
      correlationId,
      topic: meta.topic,
      audience: meta.audience,
      tone: meta.tone,
      callbackUrl: `${getPublicApiBaseUrl()}/api/webhooks/n8n/callback`,
      prompts,
      uploadTargets: [
        { variationIndex: 1, storageKey: image1Key, uploadUrl: uploadUrl1, contentType: "image/png" }
      ],
      requestedAt: new Date().toISOString()
    });

    const signed = signWebhookPayload(rawPayload, webhookConfig.webhookSecret);
    const nonceResult = await this.nonceService.recordAndVerifyNonce(signed.nonce, "generation_dispatch");
    if (!nonceResult.valid) {
      throw new GenerationError(nonceResult.reason || "Duplicate dispatch nonce", 409);
    }

    const response = await safeFetch(
      webhookConfig.webhookUrl,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-timestamp": signed.headers["x-request-timestamp"],
          "x-nonce": signed.headers["x-nonce"],
          "x-signature-sha256": signed.headers["x-signature-sha256"],
          "x-key-id": "primary",
          "x-job-id": jobId,
          "authorization": `Bearer ${webhookConfig.webhookSecret}`,
          "x-webhook-token": webhookConfig.webhookSecret
        },
        body: rawPayload
      },
      { allowLocalhostInDev: !isProduction() }
    );

    if (!response.ok) {
      throw new GenerationError(`n8n rejected generation request (HTTP ${response.status})`, 502);
    }

    await this.prisma.generationJob.update({
      where: { id: jobId },
      data: { status: "DISPATCHED" }
    });
  }

  private async executeByokJob(
    jobId: string,
    userId: string,
    prompts: { systemPrompt: string; userPrompt: string },
    openAiKey: string,
    geminiKey: string
  ) {
    // 1. Check if post already exists (for partial-failure retry)
    let existingPost = await this.prisma.generatedPost.findUnique({ where: { jobId } });

    if (!existingPost) {
      await this.prisma.generationJob.update({
        where: { id: jobId },
        data: { status: "GENERATING_TEXT", errorMessage: null }
      });

      try {
        const textResult = await this.openAi.generatePost(openAiKey, prompts);
        existingPost = await this.prisma.generatedPost.create({
          data: {
            jobId,
            userId,
            title: textResult.post.title,
            body: textResult.post.body,
            hashtags: textResult.post.hashtags,
            imagePrompt1: textResult.post.imagePrompt1
          }
        });
        await this.prisma.generationUsage.create({
          data: {
            userId,
            jobId,
            provider: "OPENAI",
            model: textResult.model,
            operation: "TEXT",
            executionMode: "BYOK",
            tokensUsed: textResult.tokensUsed ?? null,
            status: "COMPLETED"
          }
        });
      } catch (err: any) {
        await this.prisma.generationUsage.create({
          data: {
            userId,
            jobId,
            provider: "OPENAI",
            model: getOpenAiTextModel(),
            operation: "TEXT",
            executionMode: "BYOK",
            status: "FAILED"
          }
        });
        await this.prisma.generationJob.update({
          where: { id: jobId },
          data: {
            status: "FAILED",
            errorMessage: err instanceof AiProviderError ? err.message : "Text generation failed"
          }
        });
        return;
      }
    }

    // 2. Generate the single post image if not yet READY
    await this.prisma.generationJob.update({
      where: { id: jobId },
      data: { status: "GENERATING_IMAGES" }
    });

    const imageRows = await this.prisma.generatedImage.findMany({
      where: { jobId },
      orderBy: { variationIndex: "asc" }
    });

    for (const imgRow of imageRows) {
      if (imgRow.status === "READY") continue;

      const promptToUse = existingPost.imagePrompt1 || existingPost.title;

      try {
        const imgRes = await this.gemini.generateImage(geminiKey, promptToUse);
        const newKey = this.storage.buildObjectKey(
          userId,
          jobId,
          1,
          imgRes.meta.mimeType
        );
        await this.storage.putObject(newKey, imgRes.buffer, imgRes.meta.mimeType);

        await this.prisma.generatedImage.update({
          where: { id: imgRow.id },
          data: {
            storageKey: newKey,
            mimeType: imgRes.meta.mimeType,
            sizeBytes: imgRes.meta.sizeBytes,
            width: imgRes.meta.width,
            height: imgRes.meta.height,
            promptUsed: promptToUse,
            status: "READY",
            errorMessage: null
          }
        });

        await this.prisma.generationUsage.create({
          data: {
            userId,
            jobId,
            provider: "GEMINI",
            model: imgRes.model,
            operation: "IMAGE",
            executionMode: "BYOK",
            status: "COMPLETED"
          }
        });
      } catch (err: any) {
        await this.prisma.generatedImage.update({
          where: { id: imgRow.id },
          data: {
            status: "FAILED",
            promptUsed: promptToUse,
            errorMessage: err?.message || "Image generation failed"
          }
        });
        await this.prisma.generationUsage.create({
          data: {
            userId,
            jobId,
            provider: "GEMINI",
            model: getGeminiImageModel(),
            operation: "IMAGE",
            executionMode: "BYOK",
            status: "FAILED"
          }
        });
      }
    }

    // 3. Finalize job status based on post + 1 image status
    const finalImages = await this.prisma.generatedImage.findMany({ where: { jobId } });
    const readyCount = finalImages.filter((i) => i.status === "READY").length;

    let finalStatus: GenerationJobStatus = "COMPLETED";
    let errorMessage: string | null = null;
    if (readyCount < 1) {
      finalStatus = "PARTIAL_FAILED";
      errorMessage = "Post generated, but the image failed to generate. You can retry to complete the image.";
    }

    await this.prisma.generationJob.update({
      where: { id: jobId },
      data: {
        status: finalStatus,
        errorMessage,
        completedAt: finalStatus === "COMPLETED" ? new Date() : null
      }
    });
  }

  /**
   * Renews an active job's reservation lease via authenticated n8n heartbeat/progress callback.
   * Prevents active long-running n8n executions from being refunded while still in progress.
   */
  async renewReservationLease(payload: {
    jobId: string;
    correlationId?: string;
    stage?: "GENERATING_TEXT" | "GENERATING_IMAGES";
    extendMs?: number;
  }) {
    const job = await this.prisma.generationJob.findUnique({ where: { id: payload.jobId } });
    if (!job) {
      throw new GenerationError("Generation job not found", 404);
    }
    if (payload.correlationId && payload.correlationId !== job.correlationId) {
      throw new GenerationError("Correlation ID mismatch", 403);
    }
    if (["COMPLETED", "FAILED", "PARTIAL_FAILED"].includes(job.status)) {
      throw new GenerationError(`Cannot renew lease for terminal/paused job (${job.status})`, 409, "STALE_JOB_HEARTBEAT");
    }

    if (job.executionMode === "PLATFORM_FREE") {
      const ent = await this.prisma.freeGenerationEntitlement.findUnique({ where: { userId: job.userId } });
      if (!ent || ent.status !== "RESERVED" || ent.reservedJobId !== job.id) {
        throw new GenerationError("Entitlement is not reserved for this job", 409, "STALE_ENTITLEMENT_HEARTBEAT");
      }
    }

    const nextLease = new Date(Date.now() + (payload.extendMs ?? 5 * 60 * 1000));
    return this.prisma.generationJob.update({
      where: { id: job.id },
      data: {
        reservedUntil: nextLease,
        ...(payload.stage ? { status: payload.stage } : {})
      }
    });
  }

  /**
   * Processes verified n8n callback results for PLATFORM_FREE generation jobs.
   */
  async handleGenerationCallback(payload: {
    event: string;
    jobId: string;
    correlationId?: string;
    post?: unknown;
    images?: Array<{ variationIndex: number; storageKey?: string; status?: string; error?: string }>;
    error?: string;
  }) {
    const job = await this.prisma.generationJob.findUnique({
      where: { id: payload.jobId },
      include: { post: true, images: true }
    });
    if (!job) {
      throw new GenerationError("Generation job not found", 404);
    }
    if (payload.correlationId && payload.correlationId !== job.correlationId) {
      throw new GenerationError("Correlation ID mismatch", 403);
    }
    // Idempotent guard: prevent duplicate image verification or duplicate consumption on already-completed job
    if (job.status === "COMPLETED") {
      return job;
    }
    // Stale callback guard: never revive a FAILED, refunded, or abandoned job
    if (job.status === "FAILED") {
      throw new GenerationError("Cannot apply callback to a FAILED or refunded generation job", 409, "STALE_JOB_CALLBACK");
    }
    if (job.executionMode === "PLATFORM_FREE") {
      const ent = await this.prisma.freeGenerationEntitlement.findUnique({ where: { userId: job.userId } });
      if (!ent || ent.status !== "RESERVED" || ent.reservedJobId !== job.id) {
        throw new GenerationError("Entitlement reservation is no longer active for this job", 409, "STALE_ENTITLEMENT_CALLBACK");
      }
    }

    if (payload.event === "generation.failed") {
      const reason = payload.error || "n8n generation workflow reported failure";
      await this.prisma.generationJob.update({
        where: { id: job.id },
        data: { status: "FAILED", errorMessage: reason }
      });
      if (job.executionMode === "PLATFORM_FREE" && !job.post) {
        await this.entitlement.refundForJob(job.userId, job.id, reason).catch(() => {});
      }
      return this.prisma.generationJob.findUniqueOrThrow({
        where: { id: job.id },
        include: { post: true, images: true }
      });
    }

    // Validate structured post
    let validatedPost;
    try {
      validatedPost = validateGeneratedPostPayload(payload.post);
    } catch (err: any) {
      const reason = err?.message || "Invalid generated post payload from callback";
      await this.prisma.generationJob.update({
        where: { id: job.id },
        data: { status: "FAILED", errorMessage: reason }
      });
      if (job.executionMode === "PLATFORM_FREE" && !job.post) {
        await this.entitlement.refundForJob(job.userId, job.id, reason).catch(() => {});
      }
      throw new GenerationError(reason, 422);
    }

    await this.prisma.generatedPost.upsert({
      where: { jobId: job.id },
      update: {
        title: validatedPost.title,
        body: validatedPost.body,
        hashtags: validatedPost.hashtags,
        imagePrompt1: validatedPost.imagePrompt1
      },
      create: {
        jobId: job.id,
        userId: job.userId,
        title: validatedPost.title,
        body: validatedPost.body,
        hashtags: validatedPost.hashtags,
        imagePrompt1: validatedPost.imagePrompt1
      }
    });

    await this.prisma.generationUsage.create({
      data: {
        userId: job.userId,
        jobId: job.id,
        provider: "OPENAI",
        model: "gpt-5.6-luna",
        operation: "TEXT",
        executionMode: job.executionMode,
        status: "COMPLETED"
      }
    });

    // Verify the single predetermined image object in StorageService
    let readyCount = 0;
    for (const imgRow of job.images) {
      if (imgRow.status === "READY") {
        readyCount++;
        continue;
      }
      const callbackImg = payload.images?.find((i) => i.variationIndex === imgRow.variationIndex);
      if (callbackImg?.status === "FAILED") {
        await this.prisma.generatedImage.update({
          where: { id: imgRow.id },
          data: { status: "FAILED", errorMessage: callbackImg.error || "Image generation failed in workflow" }
        });
        continue;
      }

      try {
        const meta = await this.storage.verifyUploadedObject(imgRow.storageKey, imgRow.mimeType);
        await this.prisma.generatedImage.update({
          where: { id: imgRow.id },
          data: {
            mimeType: meta.mimeType,
            sizeBytes: meta.sizeBytes,
            width: meta.width,
            height: meta.height,
            promptUsed: validatedPost.imagePrompt1,
            status: "READY",
            errorMessage: null
          }
        });
        await this.prisma.generationUsage.create({
          data: {
            userId: job.userId,
            jobId: job.id,
            provider: "GEMINI",
            model: getGeminiImageModel(),
            operation: "IMAGE",
            executionMode: job.executionMode,
            status: "COMPLETED"
          }
        });
        readyCount++;
      } catch (err: any) {
        await this.prisma.generatedImage.update({
          where: { id: imgRow.id },
          data: { status: "FAILED", errorMessage: err?.message || "Uploaded image verification failed" }
        });
      }
    }

    const finalStatus: GenerationJobStatus = readyCount >= 1 ? "COMPLETED" : "PARTIAL_FAILED";
    const updatedJob = await this.prisma.$transaction(async (tx) => {
      const nextJob = await tx.generationJob.update({
        where: { id: job.id },
        data: {
          status: finalStatus,
          errorMessage:
            finalStatus === "COMPLETED"
              ? null
              : "Post generated, but the uploaded image failed verification",
          completedAt: finalStatus === "COMPLETED" ? new Date() : null
        },
        include: { post: true, images: { orderBy: { variationIndex: "asc" } } }
      });

      if (finalStatus === "COMPLETED" && job.executionMode === "PLATFORM_FREE") {
        const consumed = await tx.freeGenerationEntitlement.updateMany({
          where: { userId: job.userId, status: "RESERVED", reservedJobId: job.id },
          data: { status: "CONSUMED", consumedAt: new Date(), lastFailureReason: null }
        });
        if (consumed.count === 0) {
          const curEnt = await tx.freeGenerationEntitlement.findUnique({ where: { userId: job.userId } });
          if (!(curEnt?.status === "CONSUMED" && curEnt.reservedJobId === job.id)) {
            throw new EntitlementError("Cannot consume entitlement: reservation lost", "INVALID_TRANSITION", 409);
          }
        }
      }

      return nextJob;
    }, { timeout: 15000 });

    return updatedJob;
  }

  /**
   * Retries a FAILED or PARTIAL_FAILED job within retry limits without consuming another free entitlement.
   */
  async retryJob(userId: string, jobId: string) {
    const job = await this.prisma.generationJob.findFirst({
      where: { id: jobId, userId },
      include: {
        post: true,
        images: { orderBy: { variationIndex: "asc" } },
        researchSession: { include: { sources: true } }
      }
    });
    if (!job) {
      throw new GenerationError("Generation job not found", 404);
    }
    if (job.status !== "FAILED" && job.status !== "PARTIAL_FAILED") {
      throw new GenerationError(`Only FAILED or PARTIAL_FAILED jobs can be retried (current: ${job.status})`, 409);
    }
    if (job.retryCount >= job.maxRetries) {
      throw new GenerationError(`Maximum retry limit (${job.maxRetries}) reached for this job`, 409);
    }

    const nextCorrelationId =
      job.executionMode === "PLATFORM_FREE" ? crypto.randomUUID() : job.correlationId;

    await this.prisma.generationJob.update({
      where: { id: job.id },
      data: {
        retryCount: { increment: 1 },
        errorMessage: null,
        correlationId: nextCorrelationId,
        ...(job.executionMode === "PLATFORM_FREE"
          ? { reservedUntil: new Date(Date.now() + 10 * 60 * 1000) }
          : {})
      }
    });

    const prompts = buildGenerationPrompts({
      topic: job.topic,
      audience: job.audience ?? undefined,
      tone: job.tone ?? undefined,
      research: job.researchSession
        ? {
            topic: job.researchSession.topic,
            summary: job.researchSession.summary,
            sources: job.researchSession.sources
          }
        : null
    });

    if (job.executionMode === "BYOK") {
      const connections = await this.prisma.providerConnection.findMany({
        where: { userId, isActive: true }
      });
      const openAiConn = connections.find((c) => c.provider === "OPENAI");
      const geminiConn = connections.find((c) => c.provider === "GEMINI");
      if (!openAiConn || !geminiConn) {
        throw new GenerationError("Active OPENAI and GEMINI provider credentials are required to retry BYOK job", 400);
      }
      await this.executeByokJob(
        job.id,
        userId,
        prompts,
        decrypt(openAiConn.encryptedApiKey),
        decrypt(geminiConn.encryptedApiKey)
      );
    } else {
      if (!isPlatformFreeEnabled()) {
        throw new GenerationError(
          "Platform-funded free generation is currently disabled",
          503,
          "PLATFORM_FREE_DISABLED"
        );
      }
      const webhookConfig = getGenerationWebhookConfig();
      // Ensure entitlement is reserved for this job (either still RESERVED or re-reserve if previously refunded)
      const ent = await this.entitlement.getOrCreateEntitlement(userId);
      if (ent.status === "AVAILABLE") {
        await this.entitlement.reserveForJob(userId, job.id);
      } else if (ent.status === "CONSUMED") {
        throw new EntitlementError("Free generation entitlement has already been consumed", "ALREADY_CONSUMED", 403);
      } else if (ent.reservedJobId !== job.id) {
        throw new EntitlementError("Free generation entitlement is reserved by another job", "ALREADY_RESERVED", 409);
      }

      const img1 = job.images.find((i) => i.variationIndex === 1)!;
      await this.dispatchPlatformFreeJob(
        job.id,
        nextCorrelationId,
        { topic: job.topic, audience: job.audience, tone: job.tone },
        prompts,
        img1.storageKey,
        webhookConfig
      );
    }

    return this.prisma.generationJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { post: true, images: { orderBy: { variationIndex: "asc" } }, usages: true }
    });
  }

  /**
   * Explicitly refunds a RESERVED free entitlement for an abandoned FAILED/PARTIAL_FAILED job
   * and cleans up any partial stored objects.
   */
  async abandonAndRefundJob(userId: string, jobId: string) {
    const job = await this.prisma.generationJob.findFirst({
      where: { id: jobId, userId },
      include: { images: true }
    });
    if (!job) throw new GenerationError("Generation job not found", 404);
    if (job.status === "COMPLETED") {
      throw new GenerationError("Completed generations cannot be refunded", 409);
    }

    for (const img of job.images) {
      await this.storage.deleteObject(img.storageKey).catch(() => {});
    }

    await this.prisma.generationJob.update({
      where: { id: job.id },
      data: { status: "FAILED", errorMessage: "Abandoned by user" }
    });

    if (job.executionMode === "PLATFORM_FREE") {
      await this.entitlement.refundForJob(userId, job.id, "Abandoned by user");
    }

    return { refunded: job.executionMode === "PLATFORM_FREE", jobId: job.id };
  }
}

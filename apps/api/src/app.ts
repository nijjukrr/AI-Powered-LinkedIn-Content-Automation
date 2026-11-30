import express, { type RequestHandler, type CookieOptions } from "express";
import crypto from "node:crypto";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { CronExpressionParser } from "cron-parser";
import { getJwtSecret, getClientOrigin, getWebhookConfig, isProduction, getOwnerApprovalPassword } from "./config/env.js";
import { signWebhookPayload, verifyWebhookSignature } from "./utils/webhook-signer.js";
import { encrypt } from "./utils/crypto.js";
import { validateOutboundUrl, safeFetch, SSRFProtectionError } from "./utils/ssrf.js";
import { NonceService } from "./services/nonce-service.js";
import { TinyFishService } from "./services/tinyfish-service.js";
import { StorageService, validateImageBuffer, ImageValidationError } from "./services/storage-service.js";
import { EntitlementService, EntitlementError } from "./services/entitlement-service.js";
import { GenerationService, GenerationError } from "./services/generation-service.js";
import { LinkedInService, LinkedInServiceError } from "./services/linkedin-service.js";
import { maskApiKey } from "./services/ai-provider-adapters.js";
import {
  authRateLimiter,
  triggerRateLimiter,
  researchRateLimiter,
  generationRateLimiter,
  linkedinOAuthRateLimiter,
  linkedinPublishRateLimiter
} from "./middleware/rate-limiter.js";

const app = express();
app.set("trust proxy", 1);
const prisma = new PrismaClient();
const nonceService = new NonceService(prisma);
const tinyfishService = new TinyFishService();
const storageService = new StorageService();
const entitlementService = new EntitlementService(prisma);
const generationService = new GenerationService({
  prisma,
  storageService,
  entitlementService,
  nonceService
});
const linkedInService = new LinkedInService({
  prisma,
  storageService
});

const CLIENT_ORIGIN = getClientOrigin();

app.use(helmet());
app.use(cors({
  origin: CLIENT_ORIGIN,
  credentials: true
}));
app.use(cookieParser());
app.use(express.json({
  limit: "1mb",
  verify: (req, _res, buf) => {
    (req as any).rawBody = buf.toString("utf8");
  }
}));

// CSRF Protection Middleware for state-changing requests using cookie authentication
const csrfProtection: RequestHandler = (req, res, next) => {
  // Safe methods do not mutate state
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }

  // Non-browser or explicit API clients using Authorization: Bearer bypass CSRF origin checks
  const authHeader = req.header("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return next();
  }

  // Browser cookie authentication requests:
  const origin = req.header("origin");
  const secFetchSite = req.header("sec-fetch-site");

  // In production, reject cross-site requests
  if (process.env.NODE_ENV === "production" && secFetchSite === "cross-site") {
    return res.status(403).json({ error: "Cross-site request rejected" });
  }

  // If Origin is present, it must strictly match the trusted CLIENT_ORIGIN
  if (origin && origin !== CLIENT_ORIGIN) {
    return res.status(403).json({ error: "Invalid request origin" });
  }

  // In production, require Origin on state-changing browser cookie requests
  if (process.env.NODE_ENV === "production" && !origin) {
    return res.status(403).json({ error: "Missing required origin header for state mutation" });
  }

  return next();
};

app.use(csrfProtection);

const requireJwtSecret = () => getJwtSecret();

const COOKIE_NAME = "access_token";
const getAuthCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  maxAge: 8 * 60 * 60 * 1000, // 8 hours in ms
  path: "/"
});

// Standard 5-field Cron Expression Validator using maintained cron-parser library
export const isValidCronExpression = (cron: string): boolean => {
  if (!cron || typeof cron !== "string") return false;
  const parts = cron.trim().split(/\s+/);
  // Standard unix cron has exactly 5 fields (minute, hour, dom, month, dow)
  if (parts.length !== 5) return false;

  try {
    CronExpressionParser.parse(cron.trim());
    return true;
  } catch {
    return false;
  }
};

// IANA Timezone Validator
export const isValidTimezone = (tz: string): boolean => {
  if (!tz || typeof tz !== "string") return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const auth: RequestHandler = (req, res, next) => {
  const header = req.header("authorization");
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const cookieToken = req.cookies?.[COOKIE_NAME] as string | undefined;
  const token = bearerToken || cookieToken;

  if (!token) return res.status(401).json({ error: "Authentication required" });

  try {
    const payload = jwt.verify(token, requireJwtSecret());
    if (typeof payload === "string" || typeof payload.sub !== "string") {
      return res.status(401).json({ error: "Invalid access token" });
    }
    res.locals.userId = payload.sub;
    return next();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("JWT_SECRET")) return next(error);
    return res.status(401).json({ error: "Invalid or expired access token" });
  }
};

const verifyOwnerApprovalPassword = (provided?: string): boolean => {
  const expected = getOwnerApprovalPassword();
  if (!expected) return true;
  if (!provided) return false;
  const a = Buffer.from(provided.trim(), "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const registerSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80).optional(),
  ownerApprovalPassword: z.string().max(200).optional()
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
  ownerApprovalPassword: z.string().max(200).optional()
});

const scheduleCreateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .default("Asia/Kolkata")
    .refine((tz) => isValidTimezone(tz), {
      message: "Invalid IANA timezone identifier"
    }),
  cronExpression: z
    .string()
    .trim()
    .min(5)
    .max(100)
    .refine((cron) => isValidCronExpression(cron), {
      message: "Invalid 5-field cron expression (format: minute hour dom month dow)"
    }),
  enabled: z.boolean().default(true),
  publishingMode: z.enum(["AUTO_PUBLISH", "REQUIRE_APPROVAL"]).default("REQUIRE_APPROVAL")
});

const scheduleUpdateSchema = scheduleCreateSchema.partial();

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "linkedin-studio-api",
    ownerApprovalRequired: Boolean(getOwnerApprovalPassword())
  });
});

app.post("/api/auth/register", authRateLimiter, async (req, res, next) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid registration details", details: parsed.error.flatten() });
  if (!verifyOwnerApprovalPassword(parsed.data.ownerApprovalPassword)) {
    return res.status(403).json({
      error: "Invalid or missing Owner's Approval Password",
      code: "OWNER_APPROVAL_REQUIRED"
    });
  }
  try {
    const secret = requireJwtSecret();
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const user = await prisma.user.create({
      data: { email: parsed.data.email, passwordHash, displayName: parsed.data.displayName },
      select: { id: true, email: true, displayName: true }
    });
    const token = jwt.sign({}, secret, { subject: user.id, expiresIn: "8h" });
    res.cookie(COOKIE_NAME, token, getAuthCookieOptions());
    return res.status(201).json({ user });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return res.status(409).json({ error: "An account with this email already exists" });
    }
    return next(error);
  }
});

app.post("/api/auth/login", authRateLimiter, async (req, res, next) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid login details" });
  if (!verifyOwnerApprovalPassword(parsed.data.ownerApprovalPassword)) {
    return res.status(403).json({
      error: "Invalid or missing Owner's Approval Password",
      code: "OWNER_APPROVAL_REQUIRED"
    });
  }
  try {
    const secret = requireJwtSecret();
    const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
    if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) {
      return res.status(401).json({ error: "Email or password is incorrect" });
    }
    const token = jwt.sign({}, secret, { subject: user.id, expiresIn: "8h" });
    res.cookie(COOKIE_NAME, token, getAuthCookieOptions());
    return res.json({
      user: { id: user.id, email: user.email, displayName: user.displayName }
    });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/logout", (_req, res) => {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/"
  });
  return res.json({ message: "Successfully logged out" });
});

app.get("/api/auth/me", auth, async (_req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: res.locals.userId },
      select: { id: true, email: true, displayName: true, createdAt: true }
    });
    if (!user) return res.status(404).json({ error: "Account not found" });
    return res.json({ user });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/schedules", auth, async (_req, res, next) => {
  try {
    const schedules = await prisma.publishingSchedule.findMany({
      where: { userId: res.locals.userId },
      orderBy: { createdAt: "desc" }
    });
    return res.json({ schedules });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/schedules", auth, async (req, res, next) => {
  const parsed = scheduleCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid schedule", details: parsed.error.flatten() });
  try {
    const schedule = await prisma.publishingSchedule.create({
      data: { ...parsed.data, userId: res.locals.userId }
    });
    return res.status(201).json({ schedule });
  } catch (error) {
    return next(error);
  }
});

app.patch("/api/schedules/:id", auth, async (req, res, next) => {
  const scheduleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = scheduleUpdateSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    return res.status(400).json({ error: "Provide at least one valid schedule field", details: parsed.success ? undefined : parsed.error.flatten() });
  }
  try {
    const result = await prisma.publishingSchedule.updateMany({
      where: { id: scheduleId, userId: res.locals.userId },
      data: parsed.data
    });
    if (result.count === 0) return res.status(404).json({ error: "Schedule not found" });
    const schedule = await prisma.publishingSchedule.findFirst({
      where: { id: scheduleId, userId: res.locals.userId }
    });
    return res.json({ schedule });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/schedules/:id", auth, async (req, res, next) => {
  const scheduleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const result = await prisma.publishingSchedule.deleteMany({
      where: { id: scheduleId, userId: res.locals.userId }
    });
    if (result.count === 0) return res.status(404).json({ error: "Schedule not found" });
    return res.status(204).send();
  } catch (error) {
    return next(error);
  }
});

// Milestone 2: TinyFish Web Research & Extraction Endpoints
const researchCreateSchema = z.object({
  topic: z.string().trim().min(2, "Topic must be at least 2 characters").max(500).optional(),
  mode: z.enum(["AUTO", "MANUAL", "COMBINED"], {
    error: "Mode must be one of AUTO, MANUAL, or COMBINED"
  }),
  urls: z.array(
    z.string().trim().url("Each URL must be a valid address").refine(
      (u) => u.startsWith("http://") || u.startsWith("https://"),
      { message: "Only HTTP and HTTPS URLs are permitted" }
    )
  ).max(10, "Maximum of 10 URLs allowed per research run").optional(),
  purpose: z.string().trim().max(2000).optional(),
  maxResults: z.number().int().min(1).max(10).optional()
}).refine((data) => {
  if (data.mode === "AUTO" || data.mode === "COMBINED") {
    return Boolean(data.topic && data.topic.length >= 2);
  }
  return true;
}, {
  message: "Topic is required for AUTO and COMBINED research modes",
  path: ["topic"]
}).refine((data) => {
  if (data.mode === "MANUAL" || data.mode === "COMBINED") {
    return Array.isArray(data.urls) && data.urls.length > 0;
  }
  return true;
}, {
  message: "At least one URL is required for MANUAL and COMBINED research modes",
  path: ["urls"]
});

app.post("/api/research", auth, researchRateLimiter, async (req, res, next) => {
  const parsed = researchCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid research parameters", details: parsed.error.flatten() });
  }

  const { topic, mode, urls = [], purpose, maxResults } = parsed.data;

  // Validate candidate URLs against SSRF policies before invoking research
  if (urls.length > 0) {
    for (const u of urls) {
      const urlCheck = await validateOutboundUrl(u, {
        allowLocalhostInDev: false
      });
      if (!urlCheck.isValid) {
        return res.status(400).json({
          error: "One or more target URLs violate security or SSRF policies",
          details: urlCheck.reason,
          invalidUrl: u
        });
      }
    }
  }

  try {
    const sessionTopic = topic || urls[0] || "Web Research";

    // 1. Create initial research session in PostgreSQL
    const session = await prisma.researchSession.create({
      data: {
        userId: res.locals.userId,
        topic: sessionTopic,
        mode,
        purpose: purpose ?? null,
        status: "IN_PROGRESS"
      }
    });

    // 2. Conduct research via TinyFish service adapter
    const result = await tinyfishService.conductResearch({
      topic,
      mode,
      urls,
      purpose,
      maxSources: maxResults
    });

    // 3. Persist sources and update session status
    if (result.sources.length > 0) {
      for (const s of result.sources) {
        await prisma.researchSource.create({
          data: {
            sessionId: session.id,
            title: s.title,
            url: s.url,
            finalUrl: s.finalUrl,
            siteName: s.siteName,
            snippet: s.snippet,
            extractedContent: s.extractedContent,
            summary: s.summary,
            retrievalStatus: s.retrievalStatus,
            errorMessage: s.errorMessage ?? null,
            retrievedAt: new Date(s.retrievedAt)
          }
        });
      }
    }

    const updatedSession = await prisma.researchSession.update({
      where: { id: session.id },
      data: {
        status: result.status === "COMPLETED" ? "COMPLETED" : "FAILED",
        summary: result.summary,
        findings: {
          query: result.query,
          totalSources: result.totalSources,
          retrievalTimestamp: result.retrievalTimestamp
        },
        error: result.error ?? null
      },
      include: {
        sources: true
      }
    });

    return res.status(201).json({
      session: updatedSession,
      sources: updatedSession.sources
    });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/research", auth, async (req, res, next) => {
  try {
    const sessions = await prisma.researchSession.findMany({
      where: { userId: res.locals.userId },
      orderBy: { createdAt: "desc" },
      include: {
        _count: {
          select: { sources: true }
        }
      }
    });
    return res.json({ sessions });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/research/:id", auth, async (req, res, next) => {
  const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const session = await prisma.researchSession.findFirst({
      where: { id: sessionId, userId: res.locals.userId },
      include: { sources: true }
    });
    if (!session) {
      return res.status(404).json({ error: "Research session not found" });
    }
    return res.json({ session });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/research/:id", auth, async (req, res, next) => {
  const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const result = await prisma.researchSession.deleteMany({
      where: { id: sessionId, userId: res.locals.userId }
    });
    if (result.count === 0) {
      return res.status(404).json({ error: "Research session not found" });
    }
    return res.status(204).send();
  } catch (error) {
    return next(error);
  }
});

// ============================================================================
// Milestone 3: AI Content Generation, Entitlement & BYOK Provider Endpoints
// ============================================================================

const providerUpsertSchema = z.object({
  apiKey: z.string().trim().min(12, "API key appears too short").max(512),
  label: z.string().trim().min(1).max(80).optional()
});

const generationCreateSchema = z.object({
  topic: z.string().trim().min(2).max(500).optional(),
  researchSessionId: z.string().trim().min(5).max(100).optional(),
  audience: z.string().trim().max(200).optional(),
  tone: z.string().trim().max(120).optional(),
  executionMode: z.enum(["PLATFORM_FREE", "BYOK"]),
  idempotencyKey: z.string().trim().min(8).max(128)
}).refine((data) => Boolean(data.topic || data.researchSessionId), {
  message: "Either topic or researchSessionId is required",
  path: ["topic"]
});

const draftUpdateSchema = z.object({
  title: z.string().trim().min(3).max(220).optional(),
  body: z.string().trim().min(10).max(3500).optional(),
  hashtags: z.array(z.string().trim().min(1).max(60)).max(15).optional(),
  selectedImageId: z.string().trim().min(5).max(100).nullable().optional()
});

async function serializeGenerationJob(job: any) {
  const images = await Promise.all(
    (job.images || []).map(async (img: any) => {
      let previewUrl: string | null = null;
      if (img.status === "READY") {
        previewUrl = storageService.isS3Configured()
          ? await storageService.createPresignedPreviewUrl(img.storageKey)
          : `/api/images/${encodeURIComponent(img.id)}`;
      }
      return {
        ...img,
        previewUrl
      };
    })
  );
  return { ...job, images };
}

app.get("/api/entitlement", auth, async (_req, res, next) => {
  try {
    const entitlement = await entitlementService.getOrCreateEntitlement(res.locals.userId);
    return res.json({ entitlement });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/providers", auth, async (_req, res, next) => {
  try {
    const connections = await prisma.providerConnection.findMany({
      where: { userId: res.locals.userId },
      select: {
        id: true,
        provider: true,
        label: true,
        keyPreview: true,
        keyVersion: true,
        isActive: true,
        createdAt: true,
        updatedAt: true
      },
      orderBy: { provider: "asc" }
    });
    return res.json({ providers: connections });
  } catch (error) {
    return next(error);
  }
});

app.put("/api/providers/:provider", auth, async (req, res, next) => {
  const rawProvider = String(req.params.provider || "").toUpperCase();
  if (rawProvider !== "OPENAI" && rawProvider !== "GEMINI") {
    return res.status(400).json({ error: "Unsupported AI provider. Supported: OPENAI, GEMINI" });
  }

  const parsed = providerUpsertSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid provider credentials", details: parsed.error.flatten() });
  }

  try {
    const encryptedApiKey = encrypt(parsed.data.apiKey);
    const keyVersion = encryptedApiKey.split(":")[0] || "v1";
    const keyPreview = maskApiKey(parsed.data.apiKey);

    const connection = await prisma.providerConnection.upsert({
      where: {
        userId_provider: {
          userId: res.locals.userId,
          provider: rawProvider
        }
      },
      update: {
        label: parsed.data.label ?? null,
        encryptedApiKey,
        keyPreview,
        keyVersion,
        isActive: true
      },
      create: {
        userId: res.locals.userId,
        provider: rawProvider,
        label: parsed.data.label ?? null,
        encryptedApiKey,
        keyPreview,
        keyVersion,
        isActive: true
      },
      select: {
        id: true,
        provider: true,
        label: true,
        keyPreview: true,
        keyVersion: true,
        isActive: true,
        createdAt: true,
        updatedAt: true
      }
    });

    return res.json({ provider: connection });
  } catch (error: any) {
    if (error?.name === "EncryptionError" || String(error?.message || "").includes("ENCRYPTION_KEY")) {
      return res.status(503).json({ error: "Server credential encryption is not configured" });
    }
    return next(error);
  }
});

app.delete("/api/providers/:provider", auth, async (req, res, next) => {
  const rawProvider = String(req.params.provider || "").toUpperCase();
  if (rawProvider !== "OPENAI" && rawProvider !== "GEMINI") {
    return res.status(400).json({ error: "Unsupported AI provider" });
  }

  try {
    const result = await prisma.providerConnection.deleteMany({
      where: { userId: res.locals.userId, provider: rawProvider }
    });
    if (result.count === 0) {
      return res.status(404).json({ error: "Provider connection not found" });
    }
    return res.status(204).send();
  } catch (error) {
    return next(error);
  }
});

app.post("/api/generations", auth, generationRateLimiter, async (req, res, next) => {
  const parsed = generationCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid generation request", details: parsed.error.flatten() });
  }

  try {
    const { job, deduplicated } = await generationService.createAndExecuteGeneration({
      userId: res.locals.userId,
      topic: parsed.data.topic,
      researchSessionId: parsed.data.researchSessionId,
      audience: parsed.data.audience,
      tone: parsed.data.tone,
      executionMode: parsed.data.executionMode,
      idempotencyKey: parsed.data.idempotencyKey
    });

    const serialized = await serializeGenerationJob(job);
    return res.status(deduplicated ? 200 : 201).json({ job: serialized, deduplicated });
  } catch (error: any) {
    if (error instanceof EntitlementError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    if (error instanceof GenerationError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    return next(error);
  }
});

app.get("/api/generations", auth, async (_req, res, next) => {
  try {
    const jobs = await prisma.generationJob.findMany({
      where: { userId: res.locals.userId },
      orderBy: { createdAt: "desc" },
      include: {
        post: true,
        images: { orderBy: { variationIndex: "asc" } }
      }
    });
    const serialized = await Promise.all(jobs.map(serializeGenerationJob));
    return res.json({ jobs: serialized });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/generations/:id", auth, async (req, res, next) => {
  const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const job = await prisma.generationJob.findFirst({
      where: { id: jobId, userId: res.locals.userId },
      include: {
        post: true,
        images: { orderBy: { variationIndex: "asc" } },
        usages: true
      }
    });
    if (!job) {
      return res.status(404).json({ error: "Generation job not found" });
    }
    return res.json({ job: await serializeGenerationJob(job) });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/generations/:id/retry", auth, generationRateLimiter, async (req, res, next) => {
  const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const job = await generationService.retryJob(res.locals.userId, jobId);
    return res.json({ job: await serializeGenerationJob(job) });
  } catch (error: any) {
    if (error instanceof EntitlementError || error instanceof GenerationError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    return next(error);
  }
});

app.post("/api/generations/:id/refund", auth, async (req, res, next) => {
  const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const result = await generationService.abandonAndRefundJob(res.locals.userId, jobId);
    return res.json(result);
  } catch (error: any) {
    if (error instanceof EntitlementError || error instanceof GenerationError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    return next(error);
  }
});

app.patch("/api/generations/:id/draft", auth, async (req, res, next) => {
  const jobId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = draftUpdateSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return res.status(400).json({ error: "Provide at least one valid draft field" });
  }

  try {
    const job = await prisma.generationJob.findFirst({
      where: { id: jobId, userId: res.locals.userId },
      include: { post: true, images: true }
    });
    if (!job || !job.post) {
      return res.status(404).json({ error: "Generated draft not found" });
    }

    if (parsed.data.selectedImageId !== undefined && parsed.data.selectedImageId !== null) {
      const validImg = job.images.find(
        (img) => img.id === parsed.data.selectedImageId && img.status === "READY"
      );
      if (!validImg) {
        return res.status(400).json({ error: "Selected image does not belong to this job or is not READY" });
      }
    }

    const normalizedTags = parsed.data.hashtags
      ? Array.from(
          new Set(
            parsed.data.hashtags
              .map((t) => `#${t.trim().replace(/^#+/, "").replace(/[^a-zA-Z0-9_]/g, "")}`)
              .filter((t) => t.length > 1)
          )
        )
      : undefined;

    const updatedPost = await prisma.generatedPost.update({
      where: { id: job.post.id },
      data: {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.body !== undefined ? { body: parsed.data.body } : {}),
        ...(normalizedTags !== undefined ? { hashtags: normalizedTags } : {}),
        ...(parsed.data.selectedImageId !== undefined ? { selectedImageId: parsed.data.selectedImageId } : {}),
        isEdited: true
      }
    });

    return res.json({ post: updatedPost });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/images/:id", auth, async (req, res, next) => {
  const imageId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const img = await prisma.generatedImage.findFirst({
      where: { id: imageId, userId: res.locals.userId }
    });
    if (!img || img.status !== "READY") {
      return res.status(404).json({ error: "Generated image not found" });
    }

    if (storageService.isS3Configured()) {
      const presigned = await storageService.createPresignedPreviewUrl(img.storageKey);
      if (presigned) {
        return res.redirect(302, presigned);
      }
    }

    const { buffer } = await storageService.getObject(img.storageKey);
    res.setHeader("Content-Type", img.mimeType || "image/png");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(buffer);
  } catch (error) {
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// Milestone 4: LinkedIn OAuth 2.0 & Official Posts API Publishing
// ---------------------------------------------------------------------------

const linkedInPublishSchema = z.object({
  generationJobId: z.string().trim().min(5).max(100).optional(),
  title: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(2900),
  hashtags: z.array(z.string().trim().max(80)).max(20).optional().default([]),
  includeImage: z.boolean().optional().default(false),
  idempotencyKey: z.string().trim().min(8).max(128),
  confirmed: z.literal(true)
});

app.get("/api/auth/linkedin", auth, linkedinOAuthRateLimiter, async (req, res, next) => {
  try {
    const redirectAfter = typeof req.query.redirectAfter === "string" ? req.query.redirectAfter : undefined;
    const { authUrl } = await linkedInService.createAuthorizationUrl(res.locals.userId, redirectAfter);
    if (req.query.mode === "json") {
      return res.json({ authUrl });
    }
    return res.redirect(302, authUrl);
  } catch (error: any) {
    if (error instanceof LinkedInServiceError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    return next(error);
  }
});

app.get("/api/auth/linkedin/callback", linkedinOAuthRateLimiter, async (req, res, next) => {
  const wantsJson = req.query.format === "json" || req.header("accept")?.includes("application/json");
  let expectedUserId: string | undefined;
  const cookieToken = req.cookies?.[COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken) {
    try {
      const payload = jwt.verify(cookieToken, requireJwtSecret()) as { sub: string };
      expectedUserId = payload.sub;
    } catch {
      // If session cookie is absent/expired, DB stateRecord.userId still governs single-use state binding
    }
  }

  try {
    const result = await linkedInService.handleOAuthCallback({
      code: typeof req.query.code === "string" ? req.query.code : undefined,
      state: typeof req.query.state === "string" ? req.query.state : undefined,
      error: typeof req.query.error === "string" ? req.query.error : undefined,
      errorDescription: typeof req.query.error_description === "string" ? req.query.error_description : undefined,
      expectedUserId
    });

    if (wantsJson) {
      return res.status(200).json({ connection: result.connection, redirectAfter: result.redirectAfter });
    }
    return res.redirect(302, `${CLIENT_ORIGIN}/?linkedin=connected`);
  } catch (error: any) {
    if (error instanceof LinkedInServiceError) {
      if (wantsJson) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      return res.redirect(302, `${CLIENT_ORIGIN}/?linkedin_error=${encodeURIComponent(error.message)}`);
    }
    return next(error);
  }
});

app.get("/api/auth/linkedin/status", auth, async (_req, res, next) => {
  try {
    const connection = await linkedInService.getConnectionStatus(res.locals.userId);
    return res.json({ connection });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/linkedin/connection/status", auth, async (_req, res, next) => {
  try {
    const connection = await linkedInService.getConnectionStatus(res.locals.userId);
    return res.json({ connection });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/auth/linkedin", auth, linkedinOAuthRateLimiter, async (_req, res, next) => {
  try {
    const connection = await linkedInService.disconnect(res.locals.userId);
    return res.json({ connection });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/linkedin/publish", auth, linkedinPublishRateLimiter, async (req, res, next) => {
  const parsed = linkedInPublishSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "Invalid LinkedIn publish request (explicit confirmation and valid content required)",
      details: parsed.error.flatten()
    });
  }

  try {
    const { record, deduplicated } = await linkedInService.publishPost({
      userId: res.locals.userId,
      generationJobId: parsed.data.generationJobId,
      title: parsed.data.title,
      body: parsed.data.body,
      hashtags: parsed.data.hashtags,
      includeImage: parsed.data.includeImage,
      idempotencyKey: parsed.data.idempotencyKey,
      confirmed: parsed.data.confirmed
    });
    return res.status(deduplicated ? 200 : 201).json({ record, deduplicated });
  } catch (error: any) {
    if (error instanceof LinkedInServiceError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    return next(error);
  }
});

app.get("/api/linkedin/posts", auth, async (_req, res, next) => {
  try {
    const posts = await linkedInService.listPublishHistory(res.locals.userId);
    return res.json({ posts });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/linkedin/posts/:id", auth, async (req, res, next) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const post = await linkedInService.getPublishRecord(res.locals.userId, id);
    if (!post) {
      return res.status(404).json({ error: "Published post record not found" });
    }
    return res.json({ post });
  } catch (error) {
    return next(error);
  }
});

// Isolated dev/test presigned PUT upload endpoint (disabled in production)
if (!isProduction()) {
  app.put(
    "/api/storage/dev-upload",
    express.raw({ type: ["image/png", "image/jpeg", "image/webp", "application/octet-stream"], limit: "6mb" }),
    async (req, res, next) => {
      const key = String(req.query.key || "");
      const contentType = String(req.query.contentType || "image/png");
      const exp = parseInt(String(req.query.exp || "0"), 10);
      const sig = String(req.query.sig || "");

      if (!storageService.verifyLocalToken("PUT", key, contentType, exp, sig)) {
        return res.status(403).json({ error: "Invalid or expired presigned upload signature" });
      }

      try {
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || "");
        const meta = validateImageBuffer(buf, contentType);
        await storageService.putObject(key, buf, meta.mimeType);
        return res.status(200).json({ uploaded: true, key, ...meta });
      } catch (error: any) {
        if (error instanceof ImageValidationError) {
          return res.status(400).json({ error: error.message });
        }
        return next(error);
      }
    }
  );
}

app.post("/api/schedules/:id/trigger", auth, triggerRateLimiter, async (req, res, next) => {
  const scheduleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  // Fail closed if webhook URL or secret (< 32 chars) is missing or weak
  let webhookConfig;
  try {
    webhookConfig = getWebhookConfig();
  } catch {
    return res.status(503).json({ error: "n8n webhook is not configured or secret is invalid" });
  }

  // SSRF Protection: Pre-validate outbound webhook URL
  const urlValidation = await validateOutboundUrl(webhookConfig.webhookUrl, {
    allowLocalhostInDev: process.env.NODE_ENV !== "production"
  });
  if (!urlValidation.isValid) {
    return res.status(503).json({ error: "Webhook destination is prohibited by SSRF security policy" });
  }

  try {
    const schedule = await prisma.publishingSchedule.findFirst({
      where: { id: scheduleId, userId: res.locals.userId, enabled: true }
    });
    if (!schedule) return res.status(404).json({ error: "Enabled schedule not found" });

    const jobId = crypto.randomUUID();
    const rawPayload = JSON.stringify({
      source: "linkedin-studio",
      jobId,
      event: "schedule.manual_trigger",
      schedule: {
        id: schedule.id,
        name: schedule.name,
        timezone: schedule.timezone,
        cronExpression: schedule.cronExpression,
        publishingMode: schedule.publishingMode
      },
      aiProviders: ["OPENAI", "GEMINI", "MISTRAL", "HUGGING_FACE"],
      requestedAt: new Date().toISOString()
    });

    // HMAC-SHA256 request signing
    const signed = signWebhookPayload(rawPayload, webhookConfig.webhookSecret);

    // Persistent atomic replay prevention in PostgreSQL
    try {
      const nonceResult = await nonceService.recordAndVerifyNonce(signed.nonce, "schedule_trigger");
      if (!nonceResult.valid) {
        return res.status(409).json({ error: nonceResult.reason });
      }
    } catch (nonceErr) {
      // If database is unavailable during replay validation, fail closed
      return res.status(503).json({ error: "Replay validation failed due to database unavailability" });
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
          // Support n8n Webhook Header Auth
          "authorization": `Bearer ${webhookConfig.webhookSecret}`,
          "x-webhook-token": webhookConfig.webhookSecret
        },
        body: rawPayload
      },
      {
        allowLocalhostInDev: process.env.NODE_ENV !== "production"
      }
    );

    if (!response.ok) {
      return res.status(502).json({ error: "n8n rejected the trigger", upstreamStatus: response.status });
    }

    return res.status(202).json({
      accepted: true,
      jobId,
      scheduleId: schedule.id,
      publishingMode: schedule.publishingMode,
      message: "Execution request accepted by n8n"
    });
  } catch (error) {
    if (error instanceof SSRFProtectionError) {
      return res.status(503).json({ error: "Webhook destination is prohibited by SSRF security policy" });
    }
    return next(error);
  }
});

/**
 * Inbound Webhook Callback from n8n Cloud (n8n -> Express)
 *
 * Verifies exact raw request body bytes, timestamp freshness (< 300s),
 * HMAC-SHA256 signature, and persistent atomic nonce replay prevention in PostgreSQL.
 * Keeps user credentials, database records, and publishing actions inside Express.
 */
app.post("/api/webhooks/n8n/callback", async (req, res, next) => {
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();
  if (!webhookSecret || webhookSecret.length < 32) {
    return res.status(503).json({ error: "n8n webhook verification is not configured or secret is invalid" });
  }

  const signature = req.header("x-signature-sha256");
  const timestampHeader = req.header("x-request-timestamp");
  const nonce = req.header("x-nonce");
  const jobId = req.header("x-job-id") || req.body?.jobId;

  // 1. Validate required security headers
  if (!signature || !timestampHeader || !nonce) {
    return res.status(401).json({
      error: "Missing required security headers (x-signature-sha256, x-request-timestamp, x-nonce)"
    });
  }

  const timestamp = parseInt(timestampHeader, 10);
  if (Number.isNaN(timestamp)) {
    return res.status(401).json({ error: "Malformed x-request-timestamp header" });
  }

  // 2. Exact raw body captured by express.json({ verify: ... })
  const rawBody = (req as any).rawBody || (typeof req.body === "string" ? req.body : JSON.stringify(req.body || {}));

  // 3. Constant-time signature and timestamp validation
  const verification = verifyWebhookSignature({
    rawBody,
    signature,
    timestamp,
    nonce,
    secret: webhookSecret,
    maxAgeMs: 5 * 60 * 1000
  });

  if (!verification.isValid) {
    return res.status(401).json({ error: verification.reason || "Invalid webhook signature or expired timestamp" });
  }

  // 4. Persistent atomic replay prevention in PostgreSQL
  try {
    const nonceResult = await nonceService.recordAndVerifyNonce(nonce, "n8n_callback");
    if (!nonceResult.valid) {
      return res.status(409).json({ error: nonceResult.reason || "Duplicate or replayed webhook nonce" });
    }
  } catch (nonceErr) {
    return res.status(503).json({ error: "Replay validation failed due to database unavailability" });
  }

  // 5. Handle M3 generation callback & heartbeat events if present
  const event = req.body?.event;
  if (event === "generation.heartbeat" || event === "generation.progress") {
    if (!jobId) {
      return res.status(400).json({ error: "Missing jobId for generation heartbeat" });
    }
    try {
      const updated = await generationService.renewReservationLease({
        jobId: String(jobId),
        correlationId: req.body?.correlationId ? String(req.body.correlationId) : undefined,
        stage:
          req.body?.stage === "GENERATING_TEXT" || req.body?.stage === "GENERATING_IMAGES"
            ? req.body.stage
            : undefined
      });
      return res.status(200).json({
        accepted: true,
        jobId: updated.id,
        status: updated.status,
        reservedUntil: updated.reservedUntil,
        message: "Reservation lease renewed"
      });
    } catch (error: any) {
      if (error instanceof GenerationError || error instanceof EntitlementError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      return next(error);
    }
  }

  if (event === "generation.completed" || event === "generation.failed") {
    if (!jobId) {
      return res.status(400).json({ error: "Missing jobId for generation callback" });
    }
    try {
      const updatedJob = await generationService.handleGenerationCallback({
        event,
        jobId: String(jobId),
        correlationId: req.body?.correlationId ? String(req.body.correlationId) : undefined,
        post: req.body?.post,
        images: Array.isArray(req.body?.images) ? req.body.images : undefined,
        error: req.body?.error ? String(req.body.error) : undefined
      });
      return res.status(200).json({
        accepted: true,
        jobId: updatedJob.id,
        status: updatedJob.status,
        message: "Generation callback processed successfully"
      });
    } catch (error: any) {
      if (error instanceof GenerationError || error instanceof EntitlementError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      return next(error);
    }
  }

  // 6. Durable job acknowledgement without secret leakage
  return res.status(200).json({
    accepted: true,
    jobId: jobId ?? null,
    message: "Callback verified and accepted successfully"
  });
});

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof Error ? error.message : "Unexpected server error";
  if (message.startsWith("JWT_SECRET")) return res.status(503).json({ error: "Authentication is not configured on the server" });
  return res.status(500).json({ error: "Internal server error" });
});

export default app;

import express, { type RequestHandler, type CookieOptions } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { CronExpressionParser } from "cron-parser";
import { getJwtSecret, getClientOrigin, getWebhookConfig } from "./config/env.js";
import { signWebhookPayload, verifyWebhookSignature } from "./utils/webhook-signer.js";
import { validateOutboundUrl, safeFetch, SSRFProtectionError } from "./utils/ssrf.js";
import { NonceService } from "./services/nonce-service.js";
import { TinyFishService } from "./services/tinyfish-service.js";
import { authRateLimiter, triggerRateLimiter, researchRateLimiter } from "./middleware/rate-limiter.js";

const app = express();
const prisma = new PrismaClient();
const nonceService = new NonceService(prisma);
const tinyfishService = new TinyFishService();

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

const registerSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80).optional()
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128)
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
  res.json({ status: "ok", service: "linkedin-studio-api" });
});

app.post("/api/auth/register", authRateLimiter, async (req, res, next) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid registration details", details: parsed.error.flatten() });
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
        allowLocalhostInDev: process.env.NODE_ENV !== "production"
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

  // 5. Durable job acknowledgement without secret leakage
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

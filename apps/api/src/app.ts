import express, { type RequestHandler, type CookieOptions } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";

const app = express();
const prisma = new PrismaClient();

const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN ?? "http://localhost:5173";

app.use(helmet());
app.use(cors({
  origin: CLIENT_ORIGIN,
  credentials: true
}));
app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));

// CSRF Protection Middleware for state-changing requests using cookie authentication
const csrfProtection: RequestHandler = (req, res, next) => {
  // Safe methods do not mutate state
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }

  const origin = req.header("origin");
  const secFetchSite = req.header("sec-fetch-site");

  // In production, reject cross-site requests
  if (process.env.NODE_ENV === "production" && secFetchSite === "cross-site") {
    return res.status(403).json({ error: "Cross-site request rejected" });
  }

  // Validate Origin header if present
  if (origin && origin !== CLIENT_ORIGIN) {
    return res.status(403).json({ error: "Invalid request origin" });
  }

  return next();
};

app.use(csrfProtection);

const JWT_SECRET = process.env.JWT_SECRET;
const requireJwtSecret = () => {
  if (!JWT_SECRET || JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  return JWT_SECRET;
};

const COOKIE_NAME = "access_token";
const getAuthCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  maxAge: 8 * 60 * 60 * 1000, // 8 hours in ms
  path: "/"
});

// Standard Cron Expression Validator (5 standard fields: minute, hour, day-of-month, month, day-of-week)
export const isValidCronExpression = (cron: string): boolean => {
  if (!cron || typeof cron !== "string") return false;
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;

  const validateField = (field: string, min: number, max: number): boolean => {
    // Wildcard or step
    if (field === "*") return true;
    if (field.startsWith("*/")) {
      const step = parseInt(field.slice(2), 10);
      return !isNaN(step) && step > 0 && step <= max;
    }
    // Lists: 1,2,3 or ranges: 1-5
    const subparts = field.split(",");
    for (const sub of subparts) {
      if (sub.includes("-")) {
        const [startStr, endStr] = sub.split("-");
        const start = parseInt(startStr, 10);
        const end = parseInt(endStr, 10);
        if (isNaN(start) || isNaN(end) || start < min || end > max || start > end) {
          return false;
        }
      } else {
        const val = parseInt(sub, 10);
        if (isNaN(val) || val < min || val > max) {
          return false;
        }
      }
    }
    return true;
  };

  const [minute, hour, dom, month, dow] = parts;
  return (
    validateField(minute, 0, 59) &&
    validateField(hour, 0, 23) &&
    validateField(dom, 1, 31) &&
    validateField(month, 1, 12) &&
    validateField(dow, 0, 7) // 0 or 7 = Sunday
  );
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

app.post("/api/auth/register", async (req, res, next) => {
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

app.post("/api/auth/login", async (req, res, next) => {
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

app.post("/api/schedules/:id/trigger", auth, async (req, res, next) => {
  const scheduleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const webhookUrl = process.env.N8N_WEBHOOK_URL;
  if (!webhookUrl) return res.status(503).json({ error: "n8n webhook is not configured" });
  try {
    const schedule = await prisma.publishingSchedule.findFirst({
      where: { id: scheduleId, userId: res.locals.userId, enabled: true }
    });
    if (!schedule) return res.status(404).json({ error: "Enabled schedule not found" });

    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.N8N_WEBHOOK_SECRET ? { "x-automation-secret": process.env.N8N_WEBHOOK_SECRET } : {})
      },
      body: JSON.stringify({
        source: "linkedin-studio",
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
      })
    });
    if (!response.ok) return res.status(502).json({ error: "n8n rejected the trigger", upstreamStatus: response.status });
    return res.status(202).json({
      accepted: true,
      scheduleId: schedule.id,
      publishingMode: schedule.publishingMode,
      message: "Execution request accepted by n8n"
    });
  } catch (error) {
    return next(error);
  }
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

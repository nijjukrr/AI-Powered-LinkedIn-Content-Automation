import express from "express";
import cors from "cors";
import helmet from "helmet";
import { z } from "zod";

const app = express();

app.use(helmet());
app.use(cors({
  origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  credentials: true
}));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "linkedin-studio-api" });
});

const generateSchema = z.object({
  topic: z.string().trim().min(3).max(240),
  audience: z.string().trim().min(2).max(160).default("Students and early-career professionals"),
  tone: z.enum(["professional", "conversational", "thought-leadership"]).default("conversational"),
  includeHashtags: z.boolean().default(true)
});

app.post("/api/posts/generate", async (req, res) => {
  const parsed = generateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "Invalid request",
      details: parsed.error.flatten()
    });
  }

  // AI provider integration is deliberately not hard-coded. Add a provider adapter
  // after choosing an API and storing its key server-side.
  return res.status(501).json({
    error: "AI provider not configured",
    message: "Configure a server-side AI provider adapter to enable generation.",
    acceptedInput: parsed.data
  });
});

app.post("/api/automation/trigger", async (_req, res) => {
  const webhookUrl = process.env.N8N_WEBHOOK_URL;
  if (!webhookUrl) {
    return res.status(503).json({ error: "n8n webhook is not configured" });
  }

  // In production, authenticate the caller, validate the payload, and enforce
  // per-user authorization before forwarding an event to n8n.
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.N8N_WEBHOOK_SECRET
          ? { "x-automation-secret": process.env.N8N_WEBHOOK_SECRET }
          : {})
      },
      body: JSON.stringify({ source: "linkedin-studio", requestedAt: new Date().toISOString() })
    });
    const responseText = await response.text();
    if (!response.ok) {
      return res.status(502).json({
        error: "n8n rejected the trigger",
        upstreamStatus: response.status
      });
    }
    return res.status(202).json({ accepted: true, upstream: responseText.slice(0, 1000) });
  } catch {
    return res.status(502).json({ error: "Unable to reach n8n" });
  }
});

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

export default app;

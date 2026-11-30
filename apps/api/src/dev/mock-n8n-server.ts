import crypto from "node:crypto";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { signWebhookPayload } from "../utils/webhook-signer.js";

export type MockN8nScenario =
  | "success"
  | "content_failure"
  | "image_upload_failure"
  | "callback_http_failure"
  | "delayed"
  | "duplicate_callback";

export interface MockN8nServerOptions {
  port?: number;
  webhookSecret?: string;
  scenario?: MockN8nScenario;
  delayMs?: number;
  logger?: (entry: Record<string, unknown>) => void;
  fetchFn?: typeof fetch;
}

export interface MockN8nExecutionRecord {
  jobId: string;
  correlationId: string;
  scenario: MockN8nScenario;
  uploadStatus?: number;
  callbackStatuses: number[];
  error?: string;
  durationMs: number;
}

// Valid 67-byte 1x1 PNG buffer (>= MIN_IMAGE_BYTES = 64)
export const MOCK_PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
);

function constantTimeTokenMatch(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided.trim(), "utf8");
  const b = Buffer.from(expected.trim(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "Unknown error");
  return raw.replace(/https?:\/\/[^\s]+/gi, "[redacted-url]").slice(0, 300);
}

function validateInboundPayload(body: any): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "Request body must be a JSON object";
  }
  if (!body.jobId || typeof body.jobId !== "string" || !body.jobId.trim()) {
    return "Missing required field: jobId";
  }
  if (!body.correlationId || typeof body.correlationId !== "string" || !body.correlationId.trim()) {
    return "Missing required field: correlationId";
  }
  const hasTopic = typeof body.topic === "string" && body.topic.trim().length > 0;
  const hasPrompt = typeof body.prompts?.userPrompt === "string" && body.prompts.userPrompt.trim().length > 0;
  if (!hasTopic && !hasPrompt) {
    return "Missing required field: topic";
  }
  if (!body.callbackUrl || typeof body.callbackUrl !== "string") {
    return "Missing required field: callbackUrl";
  }
  try {
    const cb = new URL(body.callbackUrl);
    if (cb.protocol !== "http:" && cb.protocol !== "https:") {
      return "Invalid callbackUrl protocol";
    }
  } catch {
    return "Invalid callbackUrl format";
  }
  if (!Array.isArray(body.uploadTargets) || body.uploadTargets.length === 0) {
    return "Missing required field: uploadTargets[0]";
  }
  const target = body.uploadTargets[0];
  if (!target?.uploadUrl || !target?.storageKey) {
    return "uploadTargets[0] must include uploadUrl and storageKey";
  }
  return null;
}

/**
 * Creates an isolated local mock n8n webhook server for M3 Platform Free integration testing.
 * Never logs secrets, signatures, tokens, or presigned URLs.
 */
export function createMockN8nServer(options: MockN8nServerOptions = {}) {
  const port = options.port ?? Number(process.env.MOCK_N8N_PORT || 4010);
  const getSecret = () => (options.webhookSecret ?? process.env.N8N_WEBHOOK_SECRET ?? "").trim();
  const fetchFn = options.fetchFn ?? fetch;
  const log = options.logger ?? ((entry) => console.log(JSON.stringify({ service: "mock-n8n", ...entry })));
  const executions: MockN8nExecutionRecord[] = [];

  let activeScenario: MockN8nScenario =
    options.scenario ?? ((process.env.MOCK_N8N_SCENARIO as MockN8nScenario) || "success");

  const setScenario = (scenario: MockN8nScenario) => {
    activeScenario = scenario;
  };

  async function processGeneration(body: any, scenario: MockN8nScenario): Promise<MockN8nExecutionRecord> {
    const started = Date.now();
    const jobId = String(body.jobId).trim();
    const correlationId = String(body.correlationId).trim();
    const topic = String(body.topic || "LinkedIn AI Draft").trim();
    const audience = body.audience ? String(body.audience) : "builders and engineers";
    const tone = body.tone ? String(body.tone) : "practical";
    const target = body.uploadTargets[0];
    const callbackStatuses: number[] = [];
    let uploadStatus: number | undefined;

    const sendSignedCallback = async (payloadObj: Record<string, unknown>, callbackUrlOverride?: string) => {
      const secret = getSecret();
      const rawBody = JSON.stringify(payloadObj);
      const signed = signWebhookPayload(rawBody, secret);
      const targetUrl = callbackUrlOverride ?? String(body.callbackUrl);
      const res = await fetchFn(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-signature-sha256": signed.headers["x-signature-sha256"],
          "x-request-timestamp": signed.headers["x-request-timestamp"],
          "x-nonce": signed.headers["x-nonce"],
          "x-job-id": jobId
        },
        body: rawBody
      });
      callbackStatuses.push(res.status);
      log({ jobId, stage: "callback_sent", httpStatus: res.status, durationMs: Date.now() - started });
      return res;
    };

    try {
      if (scenario === "delayed") {
        const delayMs = options.delayMs ?? Number(process.env.MOCK_N8N_DELAY_MS || 500);
        await new Promise((r) => setTimeout(r, delayMs));
      }

      if (scenario === "content_failure") {
        await sendSignedCallback({
          event: "generation.failed",
          jobId,
          correlationId,
          error: "Simulated content generation failure"
        });
        const rec: MockN8nExecutionRecord = {
          jobId,
          correlationId,
          scenario,
          callbackStatuses,
          error: "Simulated content generation failure",
          durationMs: Date.now() - started
        };
        executions.push(rec);
        return rec;
      }

      if (scenario === "image_upload_failure") {
        uploadStatus = 502;
        await sendSignedCallback({
          event: "generation.failed",
          jobId,
          correlationId,
          error: "Simulated image upload failure"
        });
        const rec: MockN8nExecutionRecord = {
          jobId,
          correlationId,
          scenario,
          uploadStatus,
          callbackStatuses,
          error: "Simulated image upload failure",
          durationMs: Date.now() - started
        };
        executions.push(rec);
        return rec;
      }

      // 1. Deterministic mock LinkedIn post
      const normalizedTopic = topic.slice(0, 80);
      const mockPost = {
        title: `${normalizedTopic}: Practical Notes`,
        body: `Here is a ${tone} breakdown of ${normalizedTopic} for ${audience}.\n\nStart with deterministic boundaries, verify every external response, and keep credentials isolated on the server.`,
        hashtags: ["#AI", "#SoftwareEngineering", "#LinkedInStudio"],
        imagePrompt1: `Minimalist editorial illustration representing ${normalizedTopic} on dark slate`
      };

      // 2. Upload PNG binary to presigned upload URL
      const putRes = await fetchFn(String(target.uploadUrl), {
        method: "PUT",
        headers: {
          "Content-Type": String(target.contentType || "image/png")
        },
        body: MOCK_PNG_1X1
      });
      uploadStatus = putRes.status;
      log({ jobId, stage: "image_uploaded", httpStatus: uploadStatus, durationMs: Date.now() - started });

      if (!putRes.ok) {
        const errMsg = `Presigned image upload failed with HTTP ${putRes.status}`;
        await sendSignedCallback({
          event: "generation.failed",
          jobId,
          correlationId,
          error: errMsg
        });
        const rec: MockN8nExecutionRecord = {
          jobId,
          correlationId,
          scenario,
          uploadStatus,
          callbackStatuses,
          error: errMsg,
          durationMs: Date.now() - started
        };
        executions.push(rec);
        return rec;
      }

      const completedPayload = {
        event: "generation.completed",
        jobId,
        correlationId,
        post: mockPost,
        images: [
          {
            variationIndex: 1,
            storageKey: String(target.storageKey),
            status: "READY"
          }
        ]
      };

      if (scenario === "callback_http_failure") {
        const badUrl = String(body.callbackUrl).replace(/\/api\/webhooks\/n8n\/callback$/, "/api/webhooks/n8n/nonexistent-callback");
        await sendSignedCallback(completedPayload, badUrl);
      } else if (scenario === "duplicate_callback") {
        await sendSignedCallback(completedPayload);
        await sendSignedCallback(completedPayload);
      } else {
        await sendSignedCallback(completedPayload);
      }

      const rec: MockN8nExecutionRecord = {
        jobId,
        correlationId,
        scenario,
        uploadStatus,
        callbackStatuses,
        durationMs: Date.now() - started
      };
      executions.push(rec);
      return rec;
    } catch (err) {
      const sanitized = sanitizeErrorMessage(err);
      log({ jobId, stage: "failed", httpStatus: 500, error: sanitized, durationMs: Date.now() - started });
      const rec: MockN8nExecutionRecord = {
        jobId,
        correlationId,
        scenario,
        uploadStatus,
        callbackStatuses,
        error: sanitized,
        durationMs: Date.now() - started
      };
      executions.push(rec);
      return rec;
    }
  }

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", service: "mock-n8n-server", scenario: activeScenario }));
      return;
    }

    if (req.method !== "POST" || req.url !== "/webhook/saas-content-generation") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const secret = getSecret();
    if (!secret || secret.length < 32) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "N8N_WEBHOOK_SECRET is not configured" }));
      return;
    }

    const tokenHeader = req.headers["x-webhook-token"];
    const authHeader = req.headers["authorization"];
    const providedToken =
      typeof tokenHeader === "string"
        ? tokenHeader
        : typeof authHeader === "string" && authHeader.startsWith("Bearer ")
          ? authHeader.slice(7)
          : undefined;

    if (!constantTimeTokenMatch(providedToken, secret)) {
      log({ stage: "auth_rejected", httpStatus: 401 });
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized webhook request" }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      let body: any;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Malformed JSON body" }));
        return;
      }

      const validationError = validateInboundPayload(body);
      if (validationError) {
        log({ jobId: body?.jobId || "unknown", stage: "validation_failed", httpStatus: 400, error: validationError });
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: validationError }));
        return;
      }

      const headerScenario = req.headers["x-mock-scenario"];
      const scenario: MockN8nScenario =
        typeof headerScenario === "string" && headerScenario.trim()
          ? (headerScenario.trim() as MockN8nScenario)
          : activeScenario;

      // Respond immediately (matching n8n responseMode: "onReceived") and execute async
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Workflow was started", jobId: body.jobId }));

      void processGeneration(body, scenario);
    });
  });

  const start = (): Promise<number> =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : port;
        resolve(boundPort);
      });
    });

  const stop = (): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return { server, start, stop, setScenario, executions };
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntrypoint) {
  await import("dotenv/config");
  const instance = createMockN8nServer();
  const boundPort = await instance.start();
  console.log(`Mock n8n server listening on http://127.0.0.1:${boundPort}/webhook/saas-content-generation`);
}

import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";

import app from "../src/app.js";

const JWT_SECRET = process.env.JWT_SECRET;

describe("Schedule Trigger Security & Fail-Closed Guard (POST /api/schedules/:id/trigger)", () => {
  const originalWebhookUrl = process.env.N8N_WEBHOOK_URL;
  const originalWebhookSecret = process.env.N8N_WEBHOOK_SECRET;
  const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-456", expiresIn: "1h" });

  afterEach(() => {
    if (originalWebhookUrl !== undefined) process.env.N8N_WEBHOOK_URL = originalWebhookUrl;
    else delete process.env.N8N_WEBHOOK_URL;

    if (originalWebhookSecret !== undefined) process.env.N8N_WEBHOOK_SECRET = originalWebhookSecret;
    else delete process.env.N8N_WEBHOOK_SECRET;
  });

  it("fails closed with HTTP 503 if N8N_WEBHOOK_SECRET is completely missing", async () => {
    process.env.N8N_WEBHOOK_URL = "https://app.n8n.cloud/webhook/test-route";
    delete process.env.N8N_WEBHOOK_SECRET;

    const res = await request(app)
      .post("/api/schedules/sched-123/trigger")
      .set("Authorization", `Bearer ${validToken}`);

    assert.equal(res.status, 503);
    assert.equal(res.body.error, "n8n webhook is not configured or secret is invalid");
  });

  it("fails closed with HTTP 503 if N8N_WEBHOOK_SECRET is shorter than 32 characters", async () => {
    process.env.N8N_WEBHOOK_URL = "https://app.n8n.cloud/webhook/test-route";
    process.env.N8N_WEBHOOK_SECRET = "short-secret";

    const res = await request(app)
      .post("/api/schedules/sched-123/trigger")
      .set("Authorization", `Bearer ${validToken}`);

    assert.equal(res.status, 503);
    assert.equal(res.body.error, "n8n webhook is not configured or secret is invalid");
  });

  it("fails closed with HTTP 503 if N8N_WEBHOOK_URL is missing", async () => {
    delete process.env.N8N_WEBHOOK_URL;
    process.env.N8N_WEBHOOK_SECRET = "a".repeat(40);

    const res = await request(app)
      .post("/api/schedules/sched-123/trigger")
      .set("Authorization", `Bearer ${validToken}`);

    assert.equal(res.status, 503);
    assert.equal(res.body.error, "n8n webhook is not configured or secret is invalid");
  });

  it("fails closed with HTTP 503 if N8N_WEBHOOK_URL targets private/prohibited IP (SSRF guard)", async () => {
    process.env.N8N_WEBHOOK_URL = "http://169.254.169.254/latest/meta-data";
    process.env.N8N_WEBHOOK_SECRET = "a".repeat(40);

    const res = await request(app)
      .post("/api/schedules/sched-123/trigger")
      .set("Authorization", `Bearer ${validToken}`);

    assert.equal(res.status, 503);
    assert.equal(res.body.error, "Webhook destination is prohibited by SSRF security policy");
  });

  it("rejects unauthenticated trigger calls with HTTP 401", async () => {
    const res = await request(app).post("/api/schedules/sched-123/trigger");
    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Authentication required");
  });

  it("does not expose raw shared secrets in outbound trigger headers", async () => {
    // Audit check on signWebhookPayload and header contracts
    const { signWebhookPayload } = await import("../src/utils/webhook-signer.js");
    const secret = "a".repeat(40);
    const signed = signWebhookPayload(JSON.stringify({ test: "data" }), secret);
    
    // Ensure raw secret is not present in headers
    assert.equal((signed.headers as any)["x-automation-secret"], undefined);
    assert.ok(signed.headers["x-signature-sha256"]);
    assert.ok(signed.headers["x-nonce"]);
    assert.ok(signed.headers["x-request-timestamp"]);
  });
});

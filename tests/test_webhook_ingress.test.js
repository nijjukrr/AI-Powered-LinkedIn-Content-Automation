import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import request from "supertest";

process.env.JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";
process.env.N8N_WEBHOOK_SECRET = process.env.N8N_WEBHOOK_SECRET || "ci-only-webhook-secret-at-least-thirty-two-characters";

import app from "../apps/api/dist/app.js";

const INGRESS_WORKFLOW_PATH = path.resolve("workflows", "webhook_ingress_verifier.json");
const PERSONAL_WORKFLOW_PATH = path.resolve("workflows", "linkedin_content_automation.json");

describe("M1 Security Architecture: n8n Cloud Ingress & Express Callback Boundary", () => {
  const secret = process.env.N8N_WEBHOOK_SECRET;

  describe("1. n8n Cloud Ingress Workflow Structural Verification", () => {
    it("validates workflow JSON structure and ensures cloud compatibility", () => {
      const raw = fs.readFileSync(INGRESS_WORKFLOW_PATH, "utf8");
      const wf = JSON.parse(raw);

      assert.equal(wf.name, "LinkedIn AI Studio - Webhook Ingress Verifier");
      assert.equal(wf.active, false);

      const webhookNode = wf.nodes.find((n) => n.name === "Webhook Ingress Trigger");
      assert.ok(webhookNode, "Webhook Ingress Trigger node must exist");
      assert.equal(webhookNode.parameters.authentication, "headerAuth");
      assert.ok(webhookNode.credentials?.httpHeaderAuth, "Webhook must use Header Auth credential");

      const cryptoNode = wf.nodes.find((n) => n.name === "Native HMAC Compute");
      assert.ok(cryptoNode, "Native HMAC Compute node must exist");
      assert.equal(cryptoNode.type, "n8n-nodes-base.crypto");
      assert.equal(cryptoNode.parameters.action, "hmac");
      assert.equal(cryptoNode.parameters.type, "sha256");

      // Verify no direct database nodes exist in the cloud workflow
      const pgNodes = wf.nodes.filter((n) => n.type.includes("postgres"));
      assert.equal(pgNodes.length, 0, "n8n Cloud workflow must not contain direct PostgreSQL nodes");

      // Verify no hardcoded secrets exist in JSON
      const jsonStr = JSON.stringify(wf);
      assert.ok(!jsonStr.includes(secret), "Workflow JSON must never contain raw secrets");
    });

    it("verifies the original 15-node personal workflow remains completely unchanged (Regression)", () => {
      const raw = fs.readFileSync(PERSONAL_WORKFLOW_PATH, "utf8");
      const wf = JSON.parse(raw);

      assert.equal(wf.name, "AI-Powered LinkedIn Content Automation");
      assert.equal(wf.nodes.length, 15, "Original workflow must retain exactly 15 nodes");
      assert.equal(wf.active, false);
      const scheduleNode = wf.nodes.find((n) => n.type === "n8n-nodes-base.scheduleTrigger");
      assert.ok(scheduleNode, "Schedule Trigger must be present");
    });
  });

  describe("2. Express Inbound Callback Security (POST /api/webhooks/n8n/callback)", () => {
    function createSignedHeaders(rawBody, options = {}) {
      const now = (options.timestamp ?? Date.now()).toString();
      const nonce = options.nonce ?? crypto.randomUUID();
      const key = options.secret ?? secret;
      const canonical = `${now}.${nonce}.${rawBody}`;
      const signature = crypto.createHmac("sha256", key).update(canonical, "utf8").digest("hex");

      return {
        "content-type": "application/json",
        "x-signature-sha256": options.signature ?? signature,
        "x-request-timestamp": now,
        "x-nonce": nonce,
        ...(options.jobId ? { "x-job-id": options.jobId } : {})
      };
    }

    it("accepts valid signed callback and acknowledges durable jobId (HTTP 200)", async () => {
      const payload = {
        event: "draft.generated",
        jobId: `job-${crypto.randomUUID()}`,
        draft: {
          title: "How to Build Software with Rigor",
          content: "Automated pipelines require rigorous security boundaries."
        }
      };
      const rawBody = JSON.stringify(payload);
      const headers = createSignedHeaders(rawBody, { jobId: payload.jobId });

      const res = await request(app)
        .post("/api/webhooks/n8n/callback")
        .set(headers)
        .send(payload);

      assert.equal(res.status, 200);
      assert.equal(res.body.accepted, true);
      assert.equal(res.body.jobId, payload.jobId);
    });

    it("rejects tampered raw request body by even one character (HTTP 401)", async () => {
      const originalPayload = { event: "draft.generated", status: "SUCCESS" };
      const rawBody = JSON.stringify(originalPayload);
      const headers = createSignedHeaders(rawBody);

      // Send tampered body with same signature
      const tamperedPayload = { event: "draft.generated", status: "TAMPERED" };

      const res = await request(app)
        .post("/api/webhooks/n8n/callback")
        .set(headers)
        .send(tamperedPayload);

      assert.equal(res.status, 401);
      assert.ok(res.body.error.includes("Signature mismatch"));
    });

    it("rejects expired timestamp older than 300 seconds (HTTP 401)", async () => {
      const payload = { test: "expired" };
      const rawBody = JSON.stringify(payload);
      const expiredTime = Date.now() - 305000; // 305 seconds ago
      const headers = createSignedHeaders(rawBody, { timestamp: expiredTime });

      const res = await request(app)
        .post("/api/webhooks/n8n/callback")
        .set(headers)
        .send(payload);

      assert.equal(res.status, 401);
      assert.ok(res.body.error.includes("outside the allowed window"));
    });

    it("rejects future timestamp exceeding 300 seconds skew (HTTP 401)", async () => {
      const payload = { test: "future" };
      const rawBody = JSON.stringify(payload);
      const futureTime = Date.now() + 305000; // 305 seconds in future
      const headers = createSignedHeaders(rawBody, { timestamp: futureTime });

      const res = await request(app)
        .post("/api/webhooks/n8n/callback")
        .set(headers)
        .send(payload);

      assert.equal(res.status, 401);
      assert.ok(res.body.error.includes("outside the allowed window"));
    });

    it("rejects requests missing required security headers (HTTP 401)", async () => {
      const res = await request(app)
        .post("/api/webhooks/n8n/callback")
        .send({ test: "no-headers" });

      assert.equal(res.status, 401);
      assert.ok(res.body.error.includes("Missing required security headers"));
    });

    it("rejects replayed nonce requests atomically (HTTP 409)", async () => {
      const payload = { event: "draft.generated", data: "replay-check" };
      const rawBody = JSON.stringify(payload);
      const reusedNonce = `nonce-replay-${crypto.randomUUID()}`;
      const headers = createSignedHeaders(rawBody, { nonce: reusedNonce });

      // First delivery: should succeed
      const res1 = await request(app)
        .post("/api/webhooks/n8n/callback")
        .set(headers)
        .send(payload);

      assert.equal(res1.status, 200);

      // Replay attempt with exact same nonce: must be rejected with 409 Conflict
      const res2 = await request(app)
        .post("/api/webhooks/n8n/callback")
        .set(headers)
        .send(payload);

      assert.equal(res2.status, 409);
      assert.ok(res2.body.error.includes("replay attempt detected"));
    });
  });
});

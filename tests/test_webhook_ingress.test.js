import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const WORKFLOW_PATH = path.resolve("workflows", "webhook_ingress_verifier.json");

describe("n8n Webhook Ingress Verifier (Receiver-Side Security Automation)", () => {
  const workflowRaw = fs.readFileSync(WORKFLOW_PATH, "utf8");
  const workflow = JSON.parse(workflowRaw);
  const verifyNode = workflow.nodes.find((n) => n.name === "Verify HMAC & Timestamp");

  assert.ok(verifyNode, "Verify HMAC & Timestamp node must exist in workflow");
  const jsCode = verifyNode.parameters.jsCode;
  assert.ok(jsCode && jsCode.length > 50, "Node jsCode must contain verification script");

  function runCodeNode({ inputJson, env }) {
    const sandbox = {
      $input: {
        first: () => ({ json: inputJson })
      },
      $env: env,
      require,
      Buffer
    };
    vm.createContext(sandbox);
    return vm.runInContext(`(() => { ${jsCode} })()`, sandbox);
  }

  const testSecret = "test-secret-that-is-at-least-thirty-two-chars-long";
  const defaultEnv = {
    N8N_WEBHOOK_SECRET: testSecret,
    N8N_ALLOWED_KEY_IDS: "primary,backup-2026"
  };

  it("successfully verifies valid HMAC-SHA256 signature and fresh timestamp", () => {
    const rawBody = JSON.stringify({ event: "schedule.trigger", scheduleId: "sched-123" });
    const now = Date.now().toString();
    const nonce = crypto.randomUUID();
    const canonical = `${now}.${nonce}.${rawBody}`;
    const signature = crypto.createHmac("sha256", testSecret).update(canonical, "utf8").digest("hex");

    const result = runCodeNode({
      inputJson: {
        headers: {
          "x-signature-sha256": signature,
          "x-request-timestamp": now,
          "x-nonce": nonce,
          "x-key-id": "primary"
        },
        rawBody,
        body: JSON.parse(rawBody)
      },
      env: defaultEnv
    });

    assert.equal(result.length, 1);
    const item = result[0].json;
    assert.equal(item.verified, true);
    assert.equal(item.keyId, "primary");
    assert.equal(item.nonce, nonce);
    assert.equal(item.payload.scheduleId, "sched-123");
    // Ensure secret is never exposed in output
    assert.equal(item.secret, undefined);
    assert.equal(item.N8N_WEBHOOK_SECRET, undefined);
  });

  it("rejects request if payload is tampered by even a single character (HTTP 403)", () => {
    const rawBody = JSON.stringify({ event: "schedule.trigger", scheduleId: "sched-123" });
    const tamperedBody = JSON.stringify({ event: "schedule.trigger", scheduleId: "sched-999" });
    const now = Date.now().toString();
    const nonce = crypto.randomUUID();
    const canonical = `${now}.${nonce}.${rawBody}`;
    const signature = crypto.createHmac("sha256", testSecret).update(canonical, "utf8").digest("hex");

    const result = runCodeNode({
      inputJson: {
        headers: {
          "x-signature-sha256": signature,
          "x-request-timestamp": now,
          "x-nonce": nonce,
          "x-key-id": "primary"
        },
        rawBody: tamperedBody,
        body: JSON.parse(tamperedBody)
      },
      env: defaultEnv
    });

    assert.equal(result[0].json.verified, false);
    assert.equal(result[0].json.errorStatus, 403);
    assert.ok(result[0].json.errorMessage.includes("Invalid webhook HMAC signature"));
  });

  it("rejects expired timestamps older than 300 seconds (HTTP 401)", () => {
    const rawBody = JSON.stringify({ test: "expired" });
    const expiredTimestamp = (Date.now() - 301000).toString(); // 301s ago
    const nonce = crypto.randomUUID();
    const canonical = `${expiredTimestamp}.${nonce}.${rawBody}`;
    const signature = crypto.createHmac("sha256", testSecret).update(canonical, "utf8").digest("hex");

    const result = runCodeNode({
      inputJson: {
        headers: {
          "x-signature-sha256": signature,
          "x-request-timestamp": expiredTimestamp,
          "x-nonce": nonce
        },
        rawBody
      },
      env: defaultEnv
    });

    assert.equal(result[0].json.verified, false);
    assert.equal(result[0].json.errorStatus, 401);
    assert.ok(result[0].json.errorMessage.includes("Timestamp expired"));
  });

  it("rejects future timestamps exceeding 300 seconds tolerance (HTTP 401)", () => {
    const rawBody = JSON.stringify({ test: "future" });
    const futureTimestamp = (Date.now() + 301000).toString(); // 301s in future
    const nonce = crypto.randomUUID();
    const canonical = `${futureTimestamp}.${nonce}.${rawBody}`;
    const signature = crypto.createHmac("sha256", testSecret).update(canonical, "utf8").digest("hex");

    const result = runCodeNode({
      inputJson: {
        headers: {
          "x-signature-sha256": signature,
          "x-request-timestamp": futureTimestamp,
          "x-nonce": nonce
        },
        rawBody
      },
      env: defaultEnv
    });

    assert.equal(result[0].json.verified, false);
    assert.equal(result[0].json.errorStatus, 401);
    assert.ok(result[0].json.errorMessage.includes("clock skew exceeded"));
  });

  it("rejects requests missing signature or nonce headers (HTTP 401)", () => {
    const resultNoSig = runCodeNode({
      inputJson: {
        headers: {
          "x-request-timestamp": Date.now().toString(),
          "x-nonce": crypto.randomUUID()
        },
        rawBody: "{}"
      },
      env: defaultEnv
    });
    assert.equal(resultNoSig[0].json.verified, false);
    assert.equal(resultNoSig[0].json.errorStatus, 401);

    const resultNoNonce = runCodeNode({
      inputJson: {
        headers: {
          "x-signature-sha256": "abcdef",
          "x-request-timestamp": Date.now().toString()
        },
        rawBody: "{}"
      },
      env: defaultEnv
    });
    assert.equal(resultNoNonce[0].json.verified, false);
    assert.equal(resultNoNonce[0].json.errorStatus, 401);
  });

  it("rejects unsupported key identifiers (HTTP 401)", () => {
    const rawBody = "{}";
    const now = Date.now().toString();
    const nonce = crypto.randomUUID();
    const canonical = `${now}.${nonce}.${rawBody}`;
    const signature = crypto.createHmac("sha256", testSecret).update(canonical, "utf8").digest("hex");

    const result = runCodeNode({
      inputJson: {
        headers: {
          "x-signature-sha256": signature,
          "x-request-timestamp": now,
          "x-nonce": nonce,
          "x-key-id": "untrusted-or-revoked-key"
        },
        rawBody
      },
      env: defaultEnv
    });

    assert.equal(result[0].json.verified, false);
    assert.equal(result[0].json.errorStatus, 401);
    assert.ok(result[0].json.errorMessage.includes("Unsupported or untrusted key identifier"));
  });

  it("fails closed with HTTP 500 if server webhook secret is unconfigured", () => {
    const result = runCodeNode({
      inputJson: {
        headers: {
          "x-signature-sha256": "a".repeat(64),
          "x-request-timestamp": Date.now().toString(),
          "x-nonce": crypto.randomUUID()
        },
        rawBody: "{}"
      },
      env: {}
    });

    assert.equal(result[0].json.verified, false);
    assert.equal(result[0].json.errorStatus, 500);
    assert.ok(result[0].json.errorMessage.includes("secret is unconfigured"));
  });

  it("verifies SQL deduplication logic rejects replayed nonces atomically", async () => {
    const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    if (!dbUrl) {
      // Offline mode check
      return;
    }

    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: dbUrl });

    try {
      const testNonce = `replay-test-${crypto.randomUUID()}`;
      
      // 1. First execution: should insert successfully
      const firstResult = await prisma.$queryRawUnsafe(
        `INSERT INTO "WebhookNonce" ("nonce", "source", "expiresAt", "createdAt") VALUES ($1, 'n8n_ingress', NOW() + INTERVAL '1 hour', NOW()) ON CONFLICT ("nonce") DO NOTHING RETURNING "nonce"`,
        testNonce
      );
      assert.equal(firstResult.length, 1, "First nonce insertion must return the inserted nonce");
      assert.equal(firstResult[0].nonce, testNonce);

      // 2. Replay attempt: same nonce must return 0 rows (ON CONFLICT DO NOTHING)
      const replayResult = await prisma.$queryRawUnsafe(
        `INSERT INTO "WebhookNonce" ("nonce", "source", "expiresAt", "createdAt") VALUES ($1, 'n8n_ingress', NOW() + INTERVAL '1 hour', NOW()) ON CONFLICT ("nonce") DO NOTHING RETURNING "nonce"`,
        testNonce
      );
      assert.equal(replayResult.length, 0, "Duplicate nonce attempt must return 0 rows, triggering HTTP 409");
    } finally {
      await prisma.$disconnect();
    }
  });
});

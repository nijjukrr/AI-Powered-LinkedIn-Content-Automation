import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createMockN8nServer, MOCK_PNG_1X1 } from "../src/dev/mock-n8n-server.js";
import { verifyWebhookSignature } from "../src/utils/webhook-signer.js";

const TEST_SECRET = "mock-n8n-test-secret-0123456789abcdef";

function startStubServer(
  handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void
): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on("end", () => handler(req, Buffer.concat(chunks), res));
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind stub server"));
        return;
      }
      resolve({
        port: addr.port,
        close: () => new Promise<void>((resClose, rejClose) => server.close((err) => (err ? rejClose(err) : resClose())))
      });
    });
  });
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for condition");
}

function makeValidPayload(stubPort: number, overrides: Record<string, unknown> = {}) {
  return {
    jobId: "job-mock-123",
    correlationId: "corr-mock-123",
    topic: "Deterministic Webhook Verification",
    audience: "backend engineers",
    tone: "practical",
    callbackUrl: `http://127.0.0.1:${stubPort}/api/webhooks/n8n/callback`,
    uploadTargets: [
      {
        variationIndex: 1,
        storageKey: "generations/user-1/job-mock-123/variation-1.png",
        uploadUrl: `http://127.0.0.1:${stubPort}/presigned-upload?X-Amz-Signature=secret-sig-value`,
        contentType: "image/png"
      }
    ],
    ...overrides
  };
}

test("mock-n8n-server rejects missing or invalid webhook token with 401", async () => {
  const mock = createMockN8nServer({ port: 0, webhookSecret: TEST_SECRET, logger: () => {} });
  const port = await mock.start();
  try {
    const resMissing = await fetch(`http://127.0.0.1:${port}/webhook/saas-content-generation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(resMissing.status, 401);

    const resWrong = await fetch(`http://127.0.0.1:${port}/webhook/saas-content-generation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-token": "wrong-token"
      },
      body: JSON.stringify({})
    });
    assert.equal(resWrong.status, 401);
  } finally {
    await mock.stop();
  }
});

test("mock-n8n-server validates required fields with 400", async () => {
  const mock = createMockN8nServer({ port: 0, webhookSecret: TEST_SECRET, logger: () => {} });
  const port = await mock.start();
  try {
    const cases: Array<Record<string, unknown>> = [
      makeValidPayload(49999, { jobId: "" }),
      makeValidPayload(49999, { correlationId: "" }),
      makeValidPayload(49999, { topic: "" }),
      makeValidPayload(49999, { callbackUrl: "not-a-url" }),
      makeValidPayload(49999, { uploadTargets: [] })
    ];

    for (const payload of cases) {
      const res = await fetch(`http://127.0.0.1:${port}/webhook/saas-content-generation`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-token": TEST_SECRET
        },
        body: JSON.stringify(payload)
      });
      assert.equal(res.status, 400);
    }
  } finally {
    await mock.stop();
  }
});

test("mock-n8n-server success scenario uploads PNG and sends valid HMAC-SHA256 callback without leaking secrets in logs", async () => {
  let uploadedBytes: Buffer | null = null;
  let uploadedContentType: string | undefined;
  let callbackHeaders: http.IncomingHttpHeaders | null = null;
  let callbackRawBody = "";

  const stub = await startStubServer((req, body, res) => {
    if (req.method === "PUT" && req.url?.startsWith("/presigned-upload")) {
      uploadedBytes = body;
      uploadedContentType = req.headers["content-type"];
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === "POST" && req.url === "/api/webhooks/n8n/callback") {
      callbackHeaders = req.headers;
      callbackRawBody = body.toString("utf8");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const logs: Array<Record<string, unknown>> = [];
  const mock = createMockN8nServer({
    port: 0,
    webhookSecret: TEST_SECRET,
    scenario: "success",
    logger: (entry) => logs.push(entry)
  });
  const port = await mock.start();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/webhook/saas-content-generation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-token": TEST_SECRET
      },
      body: JSON.stringify(makeValidPayload(stub.port))
    });
    assert.equal(res.status, 200);
    const ack = (await res.json()) as { message: string; jobId: string };
    assert.equal(ack.message, "Workflow was started");
    assert.equal(ack.jobId, "job-mock-123");

    const rec = await waitFor(() => mock.executions[0]);
    assert.equal(rec.uploadStatus, 200);
    assert.deepEqual(rec.callbackStatuses, [200]);

    assert.ok(uploadedBytes);
    assert.equal(Buffer.compare(uploadedBytes, MOCK_PNG_1X1), 0);
    assert.equal(uploadedContentType, "image/png");

    assert.ok(callbackHeaders);
    assert.equal(callbackHeaders["x-job-id"], "job-mock-123");
    const sigCheck = verifyWebhookSignature({
      secret: TEST_SECRET,
      timestamp: Number(callbackHeaders["x-request-timestamp"]),
      nonce: String(callbackHeaders["x-nonce"] || ""),
      signature: String(callbackHeaders["x-signature-sha256"] || ""),
      rawBody: callbackRawBody
    });
    assert.equal(sigCheck.isValid, true);

    const parsed = JSON.parse(callbackRawBody);
    assert.equal(parsed.event, "generation.completed");
    assert.equal(parsed.jobId, "job-mock-123");
    assert.equal(parsed.correlationId, "corr-mock-123");
    assert.equal(parsed.images[0].storageKey, "generations/user-1/job-mock-123/variation-1.png");
    assert.equal(parsed.images[0].status, "READY");
    assert.ok(parsed.post.title && parsed.post.body && Array.isArray(parsed.post.hashtags));

    const serializedLogs = JSON.stringify(logs);
    assert.equal(serializedLogs.includes(TEST_SECRET), false);
    assert.equal(serializedLogs.includes("secret-sig-value"), false);
    assert.equal(serializedLogs.includes("presigned-upload"), false);
  } finally {
    await mock.stop();
    await stub.close();
  }
});

test("mock-n8n-server supports content_failure, image_upload_failure, callback_http_failure, delayed, and duplicate_callback scenarios", async () => {
  const callbacks: Array<{ url: string; nonce: string; event: string }> = [];
  const stub = await startStubServer((req, body, res) => {
    if (req.method === "PUT" && req.url?.startsWith("/presigned-upload")) {
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === "POST" && req.url === "/api/webhooks/n8n/callback") {
      const parsed = JSON.parse(body.toString("utf8"));
      callbacks.push({
        url: req.url,
        nonce: String(req.headers["x-nonce"] || ""),
        event: String(parsed.event || "")
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const mock = createMockN8nServer({
    port: 0,
    webhookSecret: TEST_SECRET,
    delayMs: 60,
    logger: () => {}
  });
  const port = await mock.start();

  const trigger = (jobId: string) =>
    fetch(`http://127.0.0.1:${port}/webhook/saas-content-generation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TEST_SECRET}`
      },
      body: JSON.stringify(makeValidPayload(stub.port, { jobId }))
    });

  try {
    mock.setScenario("content_failure");
    assert.equal((await trigger("job-cf")).status, 200);
    const recCf = await waitFor(() => mock.executions.find((e) => e.jobId === "job-cf"));
    assert.deepEqual(recCf.callbackStatuses, [200]);
    assert.equal(callbacks.find((c) => c.event === "generation.failed")?.event, "generation.failed");

    mock.setScenario("image_upload_failure");
    assert.equal((await trigger("job-iuf")).status, 200);
    const recIuf = await waitFor(() => mock.executions.find((e) => e.jobId === "job-iuf"));
    assert.equal(recIuf.uploadStatus, 502);
    assert.deepEqual(recIuf.callbackStatuses, [200]);

    mock.setScenario("callback_http_failure");
    assert.equal((await trigger("job-chf")).status, 200);
    const recChf = await waitFor(() => mock.executions.find((e) => e.jobId === "job-chf"));
    assert.deepEqual(recChf.callbackStatuses, [404]);

    mock.setScenario("delayed");
    assert.equal((await trigger("job-del")).status, 200);
    const recDel = await waitFor(() => mock.executions.find((e) => e.jobId === "job-del"));
    assert.ok(recDel.durationMs >= 50);
    assert.deepEqual(recDel.callbackStatuses, [200]);

    const beforeDup = callbacks.length;
    mock.setScenario("duplicate_callback");
    assert.equal((await trigger("job-dup")).status, 200);
    const recDup = await waitFor(() => mock.executions.find((e) => e.jobId === "job-dup"));
    assert.deepEqual(recDup.callbackStatuses, [200, 200]);
    const dupNonces = callbacks.slice(beforeDup).map((c) => c.nonce);
    assert.equal(dupNonces.length, 2);
    assert.notEqual(dupNonces[0], dupNonces[1]);
  } finally {
    await mock.stop();
    await stub.close();
  }
});

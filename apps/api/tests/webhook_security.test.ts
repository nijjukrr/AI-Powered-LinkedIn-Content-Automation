import assert from "node:assert/strict";
import { describe, it } from "node:test";
import crypto from "node:crypto";
import {
  signWebhookPayload,
  verifyWebhookSignature,
  buildCanonicalMessage
} from "../src/utils/webhook-signer.js";

describe("Webhook Signing & Verification Security (HMAC-SHA256)", () => {
  const secureSecret = "a".repeat(40); // 40-character valid secret
  const rawPayload = JSON.stringify({
    source: "linkedin-studio",
    event: "schedule.manual_trigger",
    schedule: { id: "sched-123", name: "Career Tips" }
  });

  it("successfully signs payload and verifies matching signature", () => {
    const signed = signWebhookPayload(rawPayload, secureSecret);

    assert.ok(signed.signature);
    assert.equal(signed.signature.length, 64);
    assert.ok(signed.timestamp > 0);
    assert.ok(signed.nonce);
    assert.equal(signed.headers["x-signature-sha256"], signed.signature);
    assert.equal(signed.headers["x-nonce"], signed.nonce);

    const verification = verifyWebhookSignature({
      rawBody: rawPayload,
      signature: signed.signature,
      timestamp: signed.timestamp,
      nonce: signed.nonce,
      secret: secureSecret
    });

    assert.equal(verification.isValid, true);
  });

  it("rejects signature verification if request body is altered by even one character", () => {
    const signed = signWebhookPayload(rawPayload, secureSecret);
    const tamperedPayload = rawPayload.replace("Career Tips", "Career Tips!");

    const verification = verifyWebhookSignature({
      rawBody: tamperedPayload,
      signature: signed.signature,
      timestamp: signed.timestamp,
      nonce: signed.nonce,
      secret: secureSecret
    });

    assert.equal(verification.isValid, false);
    assert.equal(verification.reason, "Signature mismatch");
  });

  it("rejects requests with timestamp older than allowed maxAgeMs", () => {
    const staleTimestamp = Date.now() - (6 * 60 * 1000); // 6 minutes ago
    const nonce = crypto.randomUUID();
    const canonicalMessage = buildCanonicalMessage(staleTimestamp, nonce, rawPayload);
    const signature = crypto.createHmac("sha256", secureSecret).update(canonicalMessage).digest("hex");

    const verification = verifyWebhookSignature({
      rawBody: rawPayload,
      signature,
      timestamp: staleTimestamp,
      nonce,
      secret: secureSecret,
      maxAgeMs: 5 * 60 * 1000 // 5 minutes window
    });

    assert.equal(verification.isValid, false);
    assert.ok(verification.reason?.includes("outside the allowed window"));
  });

  it("rejects requests with future timestamp exceeding clock-skew tolerance", () => {
    const futureTimestamp = Date.now() + (10 * 60 * 1000); // 10 minutes in the future
    const nonce = crypto.randomUUID();
    const canonicalMessage = buildCanonicalMessage(futureTimestamp, nonce, rawPayload);
    const signature = crypto.createHmac("sha256", secureSecret).update(canonicalMessage).digest("hex");

    const verification = verifyWebhookSignature({
      rawBody: rawPayload,
      signature,
      timestamp: futureTimestamp,
      nonce,
      secret: secureSecret
    });

    assert.equal(verification.isValid, false);
    assert.ok(verification.reason?.includes("outside the allowed window"));
  });

  it("rejects weak secrets shorter than 32 characters during signing", () => {
    assert.throws(
      () => signWebhookPayload(rawPayload, "too-short-secret"),
      (err: any) => err.message.includes("must be at least 32 characters")
    );
  });

  it("rejects malformed signature hex string", () => {
    const verification = verifyWebhookSignature({
      rawBody: rawPayload,
      signature: "not-a-valid-hex-64-character-string",
      timestamp: Date.now(),
      nonce: crypto.randomUUID(),
      secret: secureSecret
    });

    assert.equal(verification.isValid, false);
    assert.equal(verification.reason, "Malformed signature format");
  });

  it("measures HMAC-SHA256 signing throughput under 1,000 iterations (Performance)", () => {
    const start = performance.now();
    const iterations = 1000;

    for (let i = 0; i < iterations; i++) {
      signWebhookPayload(rawPayload, secureSecret);
    }

    const elapsedMs = performance.now() - start;
    const avgLatencyMs = elapsedMs / iterations;

    // HMAC calculation should be sub-millisecond per operation
    assert.ok(avgLatencyMs < 1.0, `Average signing latency (${avgLatencyMs.toFixed(3)}ms) must be under 1.0ms`);
  });
});

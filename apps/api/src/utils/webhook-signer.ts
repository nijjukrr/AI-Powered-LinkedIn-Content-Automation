import crypto from "node:crypto";

export interface WebhookSignOptions {
  timestamp?: number;
  nonce?: string;
  keyId?: string;
}

export interface SignedWebhookPayload {
  signature: string;
  timestamp: number;
  nonce: string;
  headers: Record<string, string>;
}

export interface VerifyWebhookOptions {
  rawBody: string;
  signature: string;
  timestamp: number;
  nonce: string;
  secret: string;
  maxAgeMs?: number; // Defaults to 300,000 ms (5 minutes)
}

/**
 * Builds the canonical message representation for HMAC-SHA256 signing.
 * Format: `<timestamp>.<nonce>.<rawBody>`
 */
export function buildCanonicalMessage(timestamp: number, nonce: string, rawBody: string): string {
  return `${timestamp}.${nonce}.${rawBody}`;
}

/**
 * Computes an HMAC-SHA256 signature for outbound webhooks and generates standard headers.
 *
 * Headers produced:
 *   - x-signature-sha256: Hex HMAC-SHA256 of canonical message
 *   - x-request-timestamp: Integer Unix timestamp in milliseconds
 *   - x-nonce: Cryptographically secure UUIDv4 nonce
 *   - x-key-id: Optional key identifier for key rotation
 */
export function signWebhookPayload(
  rawBody: string,
  secret: string,
  options?: WebhookSignOptions
): SignedWebhookPayload {
  if (!secret || secret.length < 32) {
    throw new Error("Webhook secret must be at least 32 characters for HMAC-SHA256 signing");
  }

  const timestamp = options?.timestamp ?? Date.now();
  const nonce = options?.nonce ?? crypto.randomUUID();
  const canonicalMessage = buildCanonicalMessage(timestamp, nonce, rawBody);

  const signature = crypto
    .createHmac("sha256", secret)
    .update(canonicalMessage, "utf8")
    .digest("hex");

  const headers: Record<string, string> = {
    "x-signature-sha256": signature,
    "x-request-timestamp": timestamp.toString(),
    "x-nonce": nonce
  };

  if (options?.keyId) {
    headers["x-key-id"] = options.keyId;
  }

  return {
    signature,
    timestamp,
    nonce,
    headers
  };
}

/**
 * Verifies an incoming or round-trip webhook signature with constant-time comparison
 * and timestamp replay window validation.
 */
export function verifyWebhookSignature(options: VerifyWebhookOptions): {
  isValid: boolean;
  reason?: string;
} {
  const { rawBody, signature, timestamp, nonce, secret, maxAgeMs = 5 * 60 * 1000 } = options;

  if (!secret || secret.length < 32) {
    return { isValid: false, reason: "Invalid verification secret" };
  }

  if (!signature || !/^[0-9a-fA-F]{64}$/.test(signature)) {
    return { isValid: false, reason: "Malformed signature format" };
  }

  if (!nonce || typeof nonce !== "string" || nonce.trim().length === 0) {
    return { isValid: false, reason: "Missing or empty nonce" };
  }

  const now = Date.now();
  if (Math.abs(now - timestamp) > maxAgeMs) {
    return { isValid: false, reason: `Request timestamp is outside the allowed window of ${maxAgeMs}ms` };
  }

  const canonicalMessage = buildCanonicalMessage(timestamp, nonce, rawBody);
  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(canonicalMessage, "utf8")
    .digest("hex");

  try {
    const signatureBuffer = Buffer.from(signature, "hex");
    const expectedBuffer = Buffer.from(expectedSignature, "hex");

    if (signatureBuffer.length !== expectedBuffer.length) {
      return { isValid: false, reason: "Signature length mismatch" };
    }

    const isMatch = crypto.timingSafeEqual(signatureBuffer, expectedBuffer);
    if (!isMatch) {
      return { isValid: false, reason: "Signature mismatch" };
    }

    return { isValid: true };
  } catch {
    return { isValid: false, reason: "Cryptographic comparison failure" };
  }
}

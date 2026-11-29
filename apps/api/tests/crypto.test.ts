import assert from "node:assert/strict";
import { describe, it } from "node:test";
import crypto from "node:crypto";
import { encrypt, decrypt, EncryptionError, DecryptionError } from "../src/utils/crypto.js";

describe("Cryptographic Vault (AES-256-GCM Envelope Encryption & Key Rotation)", () => {
  const testKey = crypto.randomBytes(32);
  const secondaryKey = crypto.randomBytes(32);
  const samplePlaintext = "linkedin-oauth2-access-token-secret-12345!@#$%^&*()";

  it("successfully encrypts and decrypts plaintext data", () => {
    const envelope = encrypt(samplePlaintext, testKey);
    assert.ok(envelope.startsWith("v1:"));
    const decrypted = decrypt(envelope, testKey);
    assert.equal(decrypted, samplePlaintext);
  });

  it("produces a distinct ciphertext and unique IV for identical plaintexts", () => {
    const envelope1 = encrypt(samplePlaintext, testKey);
    const envelope2 = encrypt(samplePlaintext, testKey);

    assert.notEqual(envelope1, envelope2);

    const parts1 = envelope1.split(":");
    const parts2 = envelope2.split(":");

    assert.equal(parts1[0], "v1");
    assert.equal(parts2[0], "v1");
    // parts: v1:keyId:iv:tag:ciphertext -> IV is at index 2
    assert.notEqual(parts1[2], parts2[2], "Initialization vector must be cryptographically unique per encryption");

    assert.equal(decrypt(envelope1, testKey), samplePlaintext);
    assert.equal(decrypt(envelope2, testKey), samplePlaintext);
  });

  it("generates a valid versioned envelope format v1:keyId:iv:tag:ciphertext", () => {
    const envelope = encrypt("test", { key: testKey, keyId: "key-2026-q1" });
    const parts = envelope.split(":");
    assert.equal(parts.length, 5);
    assert.equal(parts[0], "v1");
    assert.equal(parts[1], "key-2026-q1");
    assert.equal(parts[2].length, 24); // 12 bytes IV = 24 hex chars
    assert.equal(parts[3].length, 32); // 16 bytes tag = 32 hex chars
    assert.ok(parts[4].length > 0);
  });

  it("decrypts legacy 4-part envelopes (v1:iv:tag:ciphertext) for backward compatibility", () => {
    // Manually construct a 4-part envelope
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", testKey, iv);
    const ciphertext = Buffer.concat([cipher.update("legacy-payload", "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    const legacyEnvelope = `v1:${iv.toString("hex")}:${tag.toString("hex")}:${ciphertext.toString("hex")}`;
    const decrypted = decrypt(legacyEnvelope, testKey);
    assert.equal(decrypted, "legacy-payload");
  });

  it("supports key rotation with keyId resolution", () => {
    const keyRing: Record<string, string> = {
      "key-2025": crypto.randomBytes(32).toString("hex"),
      "key-2026": crypto.randomBytes(32).toString("hex")
    };

    const originalKeyRingEnv = process.env.ENCRYPTION_KEY_RING;
    const originalPrimaryKeyId = process.env.ENCRYPTION_PRIMARY_KEY_ID;
    const originalKey = process.env.ENCRYPTION_KEY;

    try {
      process.env.ENCRYPTION_KEY_RING = JSON.stringify(keyRing);
      process.env.ENCRYPTION_PRIMARY_KEY_ID = "key-2026";
      delete process.env.ENCRYPTION_KEY;

      // 1. Encrypt something with the older key-2025 explicitly
      const cipherOld = encrypt("token-from-2025", { keyId: "key-2025" });
      assert.ok(cipherOld.startsWith("v1:key-2025:"));

      // 2. Encrypt something with the new primary key (defaults to key-2026)
      const cipherNew = encrypt("token-from-2026");
      assert.ok(cipherNew.startsWith("v1:key-2026:"));

      // 3. Decrypt both without supplying explicit key - resolver uses keyId in envelope
      assert.equal(decrypt(cipherOld), "token-from-2025");
      assert.equal(decrypt(cipherNew), "token-from-2026");
    } finally {
      if (originalKeyRingEnv !== undefined) process.env.ENCRYPTION_KEY_RING = originalKeyRingEnv;
      else delete process.env.ENCRYPTION_KEY_RING;
      if (originalPrimaryKeyId !== undefined) process.env.ENCRYPTION_PRIMARY_KEY_ID = originalPrimaryKeyId;
      else delete process.env.ENCRYPTION_PRIMARY_KEY_ID;
      if (originalKey !== undefined) process.env.ENCRYPTION_KEY = originalKey;
      else delete process.env.ENCRYPTION_KEY;
    }
  });

  it("fails decryption with DecryptionError if keyId is not found in key ring", () => {
    const unknownKeyEnvelope = `v1:nonexistent-key-id:${crypto.randomBytes(12).toString("hex")}:${crypto.randomBytes(16).toString("hex")}:abcd`;
    assert.throws(
      () => decrypt(unknownKeyEnvelope),
      (err: any) => err instanceof DecryptionError && err.message.includes("not found in active key ring")
    );
  });

  it("fails decryption with DecryptionError if ciphertext is tampered with", () => {
    const envelope = encrypt(samplePlaintext, testKey);
    const parts = envelope.split(":");
    // parts: v1:keyId:iv:tag:ciphertext -> ciphertext is at index 4
    const tamperedCiphertext = parts[4].slice(0, -1) + (parts[4].endsWith("a") ? "b" : "a");
    const tamperedEnvelope = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}:${tamperedCiphertext}`;

    assert.throws(
      () => decrypt(tamperedEnvelope, testKey),
      (err: any) => err instanceof DecryptionError && err.message.includes("authentication tag verification failed")
    );
  });

  it("fails decryption with DecryptionError if auth tag is tampered with", () => {
    const envelope = encrypt(samplePlaintext, testKey);
    const parts = envelope.split(":");
    // tag is at index 3
    const tamperedTag = (parts[3].startsWith("0") ? "1" : "0") + parts[3].slice(1);
    const tamperedEnvelope = `${parts[0]}:${parts[1]}:${parts[2]}:${tamperedTag}:${parts[4]}`;

    assert.throws(
      () => decrypt(tamperedEnvelope, testKey),
      (err: any) => err instanceof DecryptionError && err.message.includes("authentication tag verification failed")
    );
  });

  it("fails decryption with DecryptionError if decrypted using the wrong key", () => {
    const envelope = encrypt(samplePlaintext, testKey);
    assert.throws(
      () => decrypt(envelope, secondaryKey),
      (err: any) => err instanceof DecryptionError
    );
  });

  it("rejects encryption if key is invalid length", () => {
    const invalidKey = Buffer.from("too-short-key");
    assert.throws(
      () => encrypt(samplePlaintext, invalidKey),
      (err: any) => err instanceof EncryptionError
    );
  });

  it("rejects decryption if envelope format is invalid", () => {
    assert.throws(
      () => decrypt("invalid-envelope", testKey),
      (err: any) => err instanceof DecryptionError
    );
    assert.throws(
      () => decrypt("v2:keyId:iv:tag:data", testKey),
      (err: any) => err instanceof DecryptionError && err.message.includes("Unsupported envelope version")
    );
  });
});

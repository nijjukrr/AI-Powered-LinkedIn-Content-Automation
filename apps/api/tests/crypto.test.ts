import assert from "node:assert/strict";
import { describe, it } from "node:test";
import crypto from "node:crypto";
import { encrypt, decrypt, EncryptionError, DecryptionError } from "../src/utils/crypto.js";

describe("Cryptographic Vault (AES-256-GCM Envelope Encryption)", () => {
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

    const [v1, iv1] = envelope1.split(":");
    const [v2, iv2] = envelope2.split(":");

    assert.equal(v1, "v1");
    assert.equal(v2, "v1");
    assert.notEqual(iv1, iv2, "Initialization vector must be cryptographically unique per encryption");

    assert.equal(decrypt(envelope1, testKey), samplePlaintext);
    assert.equal(decrypt(envelope2, testKey), samplePlaintext);
  });

  it("generates a valid versioned envelope format v1:iv:tag:ciphertext", () => {
    const envelope = encrypt("test", testKey);
    const parts = envelope.split(":");
    assert.equal(parts.length, 4);
    assert.equal(parts[0], "v1");
    assert.equal(parts[1].length, 24); // 12 bytes IV = 24 hex chars
    assert.equal(parts[2].length, 32); // 16 bytes tag = 32 hex chars
    assert.ok(parts[3].length > 0);
  });

  it("fails decryption with DecryptionError if ciphertext is tampered with", () => {
    const envelope = encrypt(samplePlaintext, testKey);
    const parts = envelope.split(":");
    // Alter last character of ciphertext hex
    const tamperedCiphertext = parts[3].slice(0, -1) + (parts[3].endsWith("a") ? "b" : "a");
    const tamperedEnvelope = `${parts[0]}:${parts[1]}:${parts[2]}:${tamperedCiphertext}`;

    assert.throws(
      () => decrypt(tamperedEnvelope, testKey),
      (err: any) => err instanceof DecryptionError && err.message.includes("authentication tag verification failed")
    );
  });

  it("fails decryption with DecryptionError if auth tag is tampered with", () => {
    const envelope = encrypt(samplePlaintext, testKey);
    const parts = envelope.split(":");
    const tamperedTag = (parts[2].startsWith("0") ? "1" : "0") + parts[2].slice(1);
    const tamperedEnvelope = `${parts[0]}:${parts[1]}:${tamperedTag}:${parts[3]}`;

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
      () => decrypt("v2:iv:tag:data", testKey),
      (err: any) => err instanceof DecryptionError && err.message.includes("Unsupported envelope version")
    );
  });
});

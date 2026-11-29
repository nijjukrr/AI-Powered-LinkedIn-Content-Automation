import crypto from "node:crypto";
import { getEncryptionKey } from "../config/env.js";

export class EncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EncryptionError";
  }
}

export class DecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecryptionError";
  }
}

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12; // 96-bit recommended standard for GCM
const AUTH_TAG_LENGTH_BYTES = 16; // 128-bit authentication tag
const CURRENT_VERSION = "v1";

/**
 * Encrypts sensitive string data using AES-256-GCM with a versioned envelope.
 *
 * Envelope Format:
 *   v1:<iv_hex>:<auth_tag_hex>:<ciphertext_hex>
 *
 * @param plaintext The secret string to encrypt
 * @param key Optional override key buffer (must be exactly 32 bytes)
 * @returns Serialized versioned envelope string
 */
export function encrypt(plaintext: string, key?: Buffer): string {
  if (typeof plaintext !== "string") {
    throw new EncryptionError("Plaintext must be a string");
  }

  const activeKey = key ?? getEncryptionKey();
  if (!Buffer.isBuffer(activeKey) || activeKey.length !== 32) {
    throw new EncryptionError("Encryption key must be a 32-byte (256-bit) Buffer");
  }

  // Generate cryptographically unique 96-bit IV for every encryption call
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, activeKey, iv);

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final()
  ]);

  const authTag = cipher.getAuthTag();

  return `${CURRENT_VERSION}:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`;
}

/**
 * Decrypts a versioned AES-256-GCM envelope.
 * Verifies authenticity before returning decrypted string.
 *
 * @param envelope Versioned envelope string (v1:<iv>:<tag>:<ciphertext>)
 * @param key Optional override key buffer (must be exactly 32 bytes)
 * @returns Decrypted UTF-8 string
 */
export function decrypt(envelope: string, key?: Buffer): string {
  if (typeof envelope !== "string" || !envelope.includes(":")) {
    throw new DecryptionError("Invalid ciphertext envelope format");
  }

  const parts = envelope.split(":");
  if (parts.length !== 4) {
    throw new DecryptionError("Malformed ciphertext envelope parts");
  }

  const [version, ivHex, tagHex, ciphertextHex] = parts;

  if (version !== CURRENT_VERSION) {
    throw new DecryptionError(`Unsupported envelope version: ${version}`);
  }

  const activeKey = key ?? getEncryptionKey();
  if (!Buffer.isBuffer(activeKey) || activeKey.length !== 32) {
    throw new DecryptionError("Decryption key must be a 32-byte (256-bit) Buffer");
  }

  try {
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(tagHex, "hex");
    const ciphertext = Buffer.from(ciphertextHex, "hex");

    if (iv.length !== IV_LENGTH_BYTES) {
      throw new DecryptionError("Invalid initialization vector length");
    }

    if (authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      throw new DecryptionError("Invalid authentication tag length");
    }

    const decipher = crypto.createDecipheriv(ALGORITHM, activeKey, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final()
    ]);

    return decrypted.toString("utf8");
  } catch (error) {
    if (error instanceof DecryptionError) throw error;
    // GCM authentication failure or tampering
    throw new DecryptionError("Decryption failed: authentication tag verification failed or ciphertext tampered");
  }
}

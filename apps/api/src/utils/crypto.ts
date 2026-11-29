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

export interface EncryptOptions {
  key?: Buffer;
  keyId?: string;
}

export interface DecryptOptions {
  key?: Buffer;
}

/**
 * Encrypts sensitive string data using AES-256-GCM with a versioned and key-identified envelope.
 *
 * Envelope Format:
 *   v1:<keyId>:<iv_hex>:<auth_tag_hex>:<ciphertext_hex>
 *
 * @param plaintext The secret string to encrypt
 * @param options Optional override key buffer and/or specific key identifier
 * @returns Serialized versioned envelope string
 */
export function encrypt(plaintext: string, options?: EncryptOptions | Buffer): string {
  if (typeof plaintext !== "string") {
    throw new EncryptionError("Plaintext must be a string");
  }

  let activeKey: Buffer;
  let keyId: string;

  if (Buffer.isBuffer(options)) {
    activeKey = options;
    keyId = "custom";
  } else if (options?.key) {
    activeKey = options.key;
    keyId = options.keyId ?? "custom";
  } else {
    const keyInfo = getEncryptionKey(options?.keyId);
    activeKey = keyInfo.keyBuffer;
    keyId = keyInfo.keyId;
  }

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

  return `${CURRENT_VERSION}:${keyId}:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`;
}

/**
 * Decrypts a versioned AES-256-GCM envelope using the appropriate key from the key ring.
 * Supports key rotation by inspecting the keyId in the envelope.
 * Also supports backward compatibility for 4-part envelopes (v1:iv:tag:data).
 *
 * @param envelope Versioned envelope string
 * @param options Optional override key buffer
 * @returns Decrypted UTF-8 string
 */
export function decrypt(envelope: string, options?: DecryptOptions | Buffer): string {
  if (typeof envelope !== "string" || !envelope.includes(":")) {
    throw new DecryptionError("Invalid ciphertext envelope format");
  }

  const parts = envelope.split(":");
  let version: string;
  let keyId: string;
  let ivHex: string;
  let tagHex: string;
  let ciphertextHex: string;

  if (parts.length === 5) {
    // Current format: v1:<keyId>:<iv>:<tag>:<ciphertext>
    [version, keyId, ivHex, tagHex, ciphertextHex] = parts;
  } else if (parts.length === 4) {
    // Backward compatibility: v1:<iv>:<tag>:<ciphertext>
    [version, ivHex, tagHex, ciphertextHex] = parts;
    keyId = "primary";
  } else {
    throw new DecryptionError("Malformed ciphertext envelope parts");
  }

  if (version !== CURRENT_VERSION) {
    throw new DecryptionError(`Unsupported envelope version: ${version}`);
  }

  let activeKey: Buffer;
  if (Buffer.isBuffer(options)) {
    activeKey = options;
  } else if (options?.key) {
    activeKey = options.key;
  } else {
    try {
      const keyInfo = getEncryptionKey(keyId);
      activeKey = keyInfo.keyBuffer;
    } catch {
      throw new DecryptionError(`Decryption key identifier '${keyId}' not found in active key ring`);
    }
  }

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

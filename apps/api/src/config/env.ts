/**
 * Centralized, validated environment configuration for LinkedIn AI Studio API.
 * Ensures security-sensitive variables are validated at the appropriate lifecycle stages.
 */

export interface WebhookConfig {
  webhookUrl: string;
  webhookSecret: string;
}

export const getEnvironment = () => process.env.NODE_ENV ?? "development";
export const isProduction = () => getEnvironment() === "production";
export const isTest = () => getEnvironment() === "test";

export const getPort = (): number => {
  const port = parseInt(process.env.PORT ?? "4000", 10);
  return Number.isNaN(port) || port <= 0 ? 4000 : port;
};

export const getClientOrigin = (): string => {
  return process.env.CLIENT_ORIGIN ?? "http://localhost:5173";
};

export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  return secret;
};

/**
 * Validates and retrieves the 256-bit master encryption key for AES-256-GCM.
 * Supports 64-character hex strings (32 bytes) or 44-character base64 strings.
 */
export const getEncryptionKey = (): Buffer => {
  const rawKey = process.env.ENCRYPTION_KEY;
  if (!rawKey || typeof rawKey !== "string") {
    throw new Error("ENCRYPTION_KEY must be configured with a 256-bit key (64 hex characters or 32-byte base64)");
  }

  const trimmed = rawKey.trim();
  let keyBuffer: Buffer;

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, "hex");
  } else if (trimmed.length === 44 && /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, "base64");
  } else {
    throw new Error("ENCRYPTION_KEY must be a valid 256-bit key (64 hex characters or 32-byte base64)");
  }

  if (keyBuffer.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be exactly 32 bytes (256 bits)");
  }

  return keyBuffer;
};

/**
 * Validates and retrieves the outbound n8n webhook URL and secret.
 * Fails closed if the secret is missing or weaker than 32 characters.
 */
export const getWebhookConfig = (): WebhookConfig => {
  const webhookUrl = process.env.N8N_WEBHOOK_URL?.trim();
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();

  if (!webhookUrl) {
    throw new Error("n8n webhook URL is not configured");
  }

  if (!webhookSecret || webhookSecret.length < 32) {
    throw new Error("n8n webhook secret must be configured with at least 32 characters");
  }

  return {
    webhookUrl,
    webhookSecret
  };
};

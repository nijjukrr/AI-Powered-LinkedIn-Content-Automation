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

function parseKeyMaterial(raw: string, context: string): Buffer {
  const trimmed = raw.trim();
  let keyBuffer: Buffer;

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, "hex");
  } else if (trimmed.length === 44 && /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, "base64");
  } else {
    throw new Error(`${context} must be a valid 256-bit key (64 hex characters or 32-byte base64)`);
  }

  if (keyBuffer.length !== 32) {
    throw new Error(`${context} must be exactly 32 bytes (256 bits)`);
  }

  return keyBuffer;
}

export interface KeyRing {
  primaryKeyId: string;
  keys: Map<string, Buffer>;
}

/**
 * Validates and retrieves the active encryption key ring for AES-256-GCM.
 * Supports:
 *   1. ENCRYPTION_KEY_RING: JSON string mapping keyId to 256-bit key string (e.g. {"k1":"...", "k2":"..."})
 *   2. ENCRYPTION_KEY: Single 256-bit key string mapped to keyId "primary"
 * Optional ENCRYPTION_PRIMARY_KEY_ID specifies which keyId is used for new encryptions.
 */
export const getKeyRing = (): KeyRing => {
  const rawRing = process.env.ENCRYPTION_KEY_RING?.trim();
  const rawSingleKey = process.env.ENCRYPTION_KEY?.trim();

  const keys = new Map<string, Buffer>();

  if (rawRing) {
    let parsed: Record<string, string>;
    try {
      parsed = JSON.parse(rawRing);
    } catch {
      throw new Error("ENCRYPTION_KEY_RING must be a valid JSON object mapping keyId to key string");
    }

    for (const [keyId, keyVal] of Object.entries(parsed)) {
      if (!keyId || typeof keyVal !== "string") continue;
      keys.set(keyId, parseKeyMaterial(keyVal, `Key in ENCRYPTION_KEY_RING [${keyId}]`));
    }
  } else if (rawSingleKey) {
    keys.set("primary", parseKeyMaterial(rawSingleKey, "ENCRYPTION_KEY"));
  }

  if (keys.size === 0) {
    throw new Error("ENCRYPTION_KEY or ENCRYPTION_KEY_RING must be configured with at least one 256-bit key");
  }

  const configuredPrimary = process.env.ENCRYPTION_PRIMARY_KEY_ID?.trim();
  let primaryKeyId = configuredPrimary || (keys.has("primary") ? "primary" : Array.from(keys.keys())[0]);

  if (!keys.has(primaryKeyId)) {
    throw new Error(`Configured primary key ID '${primaryKeyId}' not found in active key ring`);
  }

  return { primaryKeyId, keys };
};

/**
 * Validates and retrieves a 256-bit encryption key buffer.
 * If keyId is specified, retrieves that specific key from the key ring.
 * If omitted, retrieves the active primary key.
 */
export const getEncryptionKey = (keyId?: string): { keyBuffer: Buffer; keyId: string } => {
  const ring = getKeyRing();
  const targetId = keyId ?? ring.primaryKeyId;
  const keyBuffer = ring.keys.get(targetId);

  if (!keyBuffer) {
    throw new Error(`Encryption key with identifier '${targetId}' not found in key ring`);
  }

  return { keyBuffer, keyId: targetId };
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

export interface S3StorageConfig {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  bucketName: string;
}

/**
 * Retrieves S3-compatible object storage configuration (e.g., Neon Object Storage).
 * Returns null when unconfigured so callers can fail closed in production or use isolated dev storage in non-production.
 */
export const getS3Config = (): S3StorageConfig | null => {
  const endpoint = process.env.AWS_ENDPOINT_URL_S3?.trim();
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
  const region = process.env.AWS_REGION?.trim() || "us-east-2";
  const bucketName = process.env.S3_BUCKET_NAME?.trim();

  if (!endpoint || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }

  return { endpoint, accessKeyId, secretAccessKey, region, bucketName };
};

/**
 * Validates and retrieves the outbound n8n M3 generation webhook URL and shared secret.
 */
export const getGenerationWebhookConfig = (): WebhookConfig => {
  const webhookUrl = process.env.N8N_GENERATION_WEBHOOK_URL?.trim();
  const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();

  if (!webhookUrl) {
    throw new Error("n8n generation webhook URL is not configured");
  }
  if (!webhookSecret || webhookSecret.length < 32) {
    throw new Error("n8n webhook secret must be configured with at least 32 characters");
  }

  return { webhookUrl, webhookSecret };
};

export const getPublicApiBaseUrl = (): string => {
  return (process.env.PUBLIC_API_BASE_URL?.trim() || `http://localhost:${getPort()}`).replace(/\/+$/, "");
};

/**
 * Returns the configured OpenAI text generation model ID for BYOK & usage tracking.
 */
export const getOpenAiTextModel = (): string => {
  return process.env.OPENAI_TEXT_MODEL?.trim() || "gpt-6.1-terra";
};

/**
 * Returns the configured Google Gemini image generation model ID for BYOK & usage tracking.
 */
export const getGeminiImageModel = (): string => {
  return process.env.GEMINI_IMAGE_MODEL?.trim() || "gemini-3.1-flash-image";
};

/**
 * Global enable/disable kill switch for platform-funded free generation.
 * Default: enabled (true) unless explicitly set to "false" / "0" / "no".
 */
export const isPlatformFreeEnabled = (): boolean => {
  const raw = process.env.PLATFORM_FREE_ENABLED?.trim().toLowerCase();
  if (!raw) return true;
  return raw !== "false" && raw !== "0" && raw !== "no";
};

/**
 * Configurable global daily cap on PLATFORM_FREE generation jobs (UTC day).
 * Default: null (no global daily cap enforced unless configured to a positive integer).
 */
export const getPlatformFreeDailyLimit = (): number | null => {
  const raw = process.env.PLATFORM_FREE_DAILY_LIMIT?.trim();
  if (!raw) return null;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

/**
 * Configurable global total cap on PLATFORM_FREE generation jobs.
 * Default: null (no total cap enforced unless configured to a positive integer).
 */
export const getPlatformFreeMaxTotal = (): number | null => {
  const raw = process.env.PLATFORM_FREE_MAX_TOTAL?.trim();
  if (!raw) return null;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

/**
 * Configurable email-verification requirement for PLATFORM_FREE generation.
 * Default: false (until email verification column and delivery are enabled).
 */
export const isEmailVerificationRequiredForFree = (): boolean => {
  const raw = process.env.REQUIRE_EMAIL_VERIFICATION_FOR_FREE?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
};

/**
 * Retrieves the TinyFish API key from environment variables.
 * Fails closed if missing or empty.
 */
export const getTinyFishApiKey = (): string => {
  const apiKey = process.env.TINYFISH_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("TINYFISH_API_KEY is not configured in environment");
  }
  return apiKey;
};

export interface LinkedInOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  apiVersion: string;
  scopes: string[];
  oauthBaseUrl: string;
  apiBaseUrl: string;
}

/**
 * Reads LinkedIn OAuth 2.0 & Posts API configuration.
 * Fails closed when client credentials or redirect URI are not configured.
 */
export const getLinkedInConfig = (): LinkedInOAuthConfig => {
  const clientId = process.env.LINKEDIN_CLIENT_ID?.trim();
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET?.trim();
  const redirectUri = process.env.LINKEDIN_REDIRECT_URI?.trim();
  const apiVersion = (process.env.LINKEDIN_API_VERSION?.trim() || "202502").replace(/[^0-9]/g, "");

  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error("LinkedIn OAuth is not configured (LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, LINKEDIN_REDIRECT_URI required)");
  }

  let parsedRedirect: URL;
  try {
    parsedRedirect = new URL(redirectUri);
  } catch {
    throw new Error("LINKEDIN_REDIRECT_URI must be a valid URL");
  }

  if (isProduction() && parsedRedirect.protocol !== "https:") {
    throw new Error("LINKEDIN_REDIRECT_URI must use HTTPS in production");
  }

  const rawScopes = process.env.LINKEDIN_SCOPES?.trim();
  const scopes = rawScopes
    ? rawScopes.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
    : ["openid", "profile", "email", "w_member_social"];

  return {
    clientId,
    clientSecret,
    redirectUri,
    apiVersion: apiVersion.length === 6 ? apiVersion : "202502",
    scopes,
    oauthBaseUrl: (process.env.LINKEDIN_OAUTH_BASE_URL?.trim() || "https://www.linkedin.com/oauth/v2").replace(/\/+$/, ""),
    apiBaseUrl: (process.env.LINKEDIN_API_BASE_URL?.trim() || "https://api.linkedin.com").replace(/\/+$/, "")
  };
};

/**
 * Optional Owner's Approval Password for gating login & registration in public deployments.
 */
export const getOwnerApprovalPassword = (): string | null => {
  const raw = process.env.OWNER_APPROVAL_PASSWORD?.trim();
  return raw ? raw : null;
};

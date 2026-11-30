import crypto from "node:crypto";
import type { PrismaClient, LinkedInConnectionStatus, LinkedInPublishStatus } from "@prisma/client";
import { getLinkedInConfig, getKeyRing, isTest, type LinkedInOAuthConfig } from "../config/env.js";
import { encrypt, decrypt } from "../utils/crypto.js";
import { safeFetch } from "../utils/ssrf.js";
import { StorageService, validateImageBuffer } from "./storage-service.js";

export const LINKEDIN_MAX_COMMENTARY_CHARS = 3000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const LINKEDIN_HTTP_TIMEOUT_MS = 15_000;

export class LinkedInServiceError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 400, code = "LINKEDIN_ERROR") {
    super(message);
    this.name = "LinkedInServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SafeLinkedInConnection {
  connected: boolean;
  status: LinkedInConnectionStatus | "DISCONNECTED";
  linkedinMemberId?: string;
  authorUrn?: string;
  displayName?: string | null;
  email?: string | null;
  profileImageUrl?: string | null;
  scopes: string[];
  tokenExpiresAt?: string;
  hasRefreshToken: boolean;
  updatedAt?: string;
}

export interface LinkedInHttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type LinkedInFetchFn = (url: string, init?: RequestInit) => Promise<LinkedInHttpResponse>;

export interface LinkedInServiceOptions {
  prisma: PrismaClient;
  storageService: StorageService;
  configProvider?: () => LinkedInOAuthConfig;
  fetchFn?: LinkedInFetchFn;
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function sanitizeLinkedInError(status: number, rawText: string): string {
  const cleaned = rawText
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [redacted]")
    .replace(/https?:\/\/[^\s"]+/gi, "[redacted-url]")
    .slice(0, 240);
  if (status === 401) return "LinkedIn access token is expired or revoked. Please reconnect LinkedIn.";
  if (status === 403) return "LinkedIn permission denied (missing w_member_social or product approval).";
  if (status === 429) return "LinkedIn API rate limit reached. Please retry later.";
  if (status >= 500) return `LinkedIn service temporarily unavailable (HTTP ${status}).`;
  return cleaned || `LinkedIn API rejected request with HTTP ${status}.`;
}

export function formatLinkedInCommentary(title: string, body: string, hashtags: string[]): string {
  const cleanTitle = title.trim();
  const cleanBody = body.trim();
  const seenTags = new Set<string>();
  const cleanTags: string[] = [];
  for (const raw of hashtags) {
    const cleaned = raw.trim().replace(/^#+/, "").replace(/[^a-zA-Z0-9_]/g, "");
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (!seenTags.has(lower)) {
      seenTags.add(lower);
      cleanTags.push(`#${cleaned}`);
    }
  }

  const parts: string[] = [];
  if (cleanTitle) parts.push(cleanTitle);
  if (cleanBody) parts.push(cleanBody);
  if (cleanTags.length > 0) parts.push(cleanTags.join(" "));

  const combined = parts.join("\n\n").trim();
  if (!combined) {
    throw new LinkedInServiceError("Post content cannot be empty", 400, "EMPTY_POST_CONTENT");
  }
  if (combined.length > LINKEDIN_MAX_COMMENTARY_CHARS) {
    throw new LinkedInServiceError(
      `Post exceeds LinkedIn's ${LINKEDIN_MAX_COMMENTARY_CHARS}-character limit (${combined.length} chars)`,
      400,
      "COMMENTARY_TOO_LONG"
    );
  }
  return combined;
}

export function buildLinkedInPostUrl(postUrn: string | null | undefined): string | null {
  if (!postUrn) return null;
  if (/^urn:li:(share|ugcPost):[A-Za-z0-9_-]+$/.test(postUrn)) {
    return `https://www.linkedin.com/feed/update/${encodeURIComponent(postUrn)}/`;
  }
  return null;
}

export class LinkedInService {
  private readonly prisma: PrismaClient;
  private readonly storage: StorageService;
  private readonly getConfig: () => LinkedInOAuthConfig;
  private readonly fetchFn: LinkedInFetchFn;

  constructor(options: LinkedInServiceOptions) {
    this.prisma = options.prisma;
    this.storage = options.storageService;
    this.getConfig = options.configProvider ?? getLinkedInConfig;
    this.fetchFn = options.fetchFn ?? ((url, init) => safeFetch(url, init, { allowLocalhostInDev: isTest() }));
  }

  private getApiHeaders(accessToken: string, apiVersion: string, extra: Record<string, string> = {}): Record<string, string> {
    return {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": apiVersion,
      "X-Restli-Protocol-Version": "2.0.0",
      ...extra
    };
  }

  /**
   * Generates a single-use cryptographic OAuth state bound to the authenticated user.
   */
  public async createAuthorizationUrl(userId: string, redirectAfter?: string): Promise<{
    authUrl: string;
    state: string;
    expiresAt: Date;
  }> {
    let config: LinkedInOAuthConfig;
    try {
      config = this.getConfig();
    } catch (err: any) {
      throw new LinkedInServiceError(err?.message || "LinkedIn OAuth is not configured", 503, "LINKEDIN_NOT_CONFIGURED");
    }

    const state = crypto.randomBytes(32).toString("base64url");
    const stateHash = sha256Hex(state);
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS);

    const safeRedirectAfter =
      redirectAfter && redirectAfter.startsWith("/") && !redirectAfter.startsWith("//")
        ? redirectAfter.slice(0, 200)
        : "/studio";

    await this.prisma.linkedInOAuthState.create({
      data: {
        stateHash,
        userId,
        redirectAfter: safeRedirectAfter,
        expiresAt
      }
    });

    const params = new URLSearchParams({
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      state,
      scope: config.scopes.join(" ")
    });

    return {
      authUrl: `${config.oauthBaseUrl}/authorization?${params.toString()}`,
      state,
      expiresAt
    };
  }

  /**
   * Validates OAuth state, exchanges authorization code server-side, verifies member identity via OpenID Connect,
   * and stores encrypted tokens at rest.
   */
  public async handleOAuthCallback(input: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
    expectedUserId?: string;
  }): Promise<{ connection: SafeLinkedInConnection; redirectAfter: string }> {
    if (input.error) {
      const denied = input.error === "user_cancelled_login" || input.error === "user_cancelled_authorize" || input.error === "access_denied";
      throw new LinkedInServiceError(
        denied ? "LinkedIn authorization was cancelled or denied." : `LinkedIn authorization failed: ${input.error}`,
        400,
        denied ? "OAUTH_ACCESS_DENIED" : "OAUTH_PROVIDER_ERROR"
      );
    }

    if (!input.state || !input.code) {
      throw new LinkedInServiceError("Missing OAuth state or authorization code", 400, "OAUTH_MISSING_PARAMS");
    }

    const stateHash = sha256Hex(input.state.trim());
    const now = new Date();

    const stateRecord = await this.prisma.linkedInOAuthState.findUnique({ where: { stateHash } });
    if (!stateRecord) {
      throw new LinkedInServiceError("Invalid OAuth state", 403, "OAUTH_INVALID_STATE");
    }
    if (input.expectedUserId && stateRecord.userId !== input.expectedUserId) {
      throw new LinkedInServiceError("OAuth state does not belong to the authenticated user", 403, "OAUTH_STATE_USER_MISMATCH");
    }
    if (stateRecord.consumedAt) {
      throw new LinkedInServiceError("OAuth state has already been used", 409, "OAUTH_STATE_REPLAYED");
    }
    if (stateRecord.expiresAt <= now) {
      throw new LinkedInServiceError("OAuth state has expired. Please try connecting again.", 400, "OAUTH_STATE_EXPIRED");
    }

    // Atomically mark state consumed to prevent concurrent replay
    const consumed = await this.prisma.linkedInOAuthState.updateMany({
      where: { stateHash, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now }
    });
    if (consumed.count === 0) {
      throw new LinkedInServiceError("OAuth state has already been consumed", 409, "OAUTH_STATE_REPLAYED");
    }

    let config: LinkedInOAuthConfig;
    try {
      config = this.getConfig();
    } catch (err: any) {
      throw new LinkedInServiceError(err?.message || "LinkedIn OAuth is not configured", 503, "LINKEDIN_NOT_CONFIGURED");
    }

    // Exchange authorization code server-side
    const tokenForm = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code.trim(),
      redirect_uri: config.redirectUri,
      client_id: config.clientId,
      client_secret: config.clientSecret
    });

    let tokenRes: LinkedInHttpResponse;
    try {
      tokenRes = await this.fetchFn(`${config.oauthBaseUrl}/accessToken`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: tokenForm.toString(),
        signal: AbortSignal.timeout(LINKEDIN_HTTP_TIMEOUT_MS)
      });
    } catch {
      throw new LinkedInServiceError("Network error while contacting LinkedIn token endpoint", 502, "OAUTH_NETWORK_ERROR");
    }

    const tokenRaw = await tokenRes.text();
    let tokenJson: any = {};
    try {
      tokenJson = JSON.parse(tokenRaw);
    } catch {
      throw new LinkedInServiceError("Invalid response from LinkedIn token endpoint", 502, "OAUTH_INVALID_TOKEN_RESPONSE");
    }

    if (!tokenRes.ok || !tokenJson?.access_token) {
      const errCode = String(tokenJson?.error || "token_exchange_failed");
      const msg =
        errCode === "invalid_grant"
          ? "LinkedIn authorization code is invalid or expired."
          : errCode === "invalid_redirect_uri"
            ? "LinkedIn redirect URI mismatch."
            : "Failed to exchange LinkedIn authorization code.";
      throw new LinkedInServiceError(msg, 400, "OAUTH_TOKEN_EXCHANGE_FAILED");
    }

    const accessToken = String(tokenJson.access_token);
    const expiresInSec = Number(tokenJson.expires_in || 5184000); // default 60 days per LinkedIn spec
    const tokenExpiresAt = new Date(Date.now() + Math.max(60, expiresInSec) * 1000);

    const refreshToken = typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token.trim()
      ? tokenJson.refresh_token.trim()
      : null;
    const refreshExpiresIn = Number(tokenJson.refresh_token_expires_in || 0);
    const refreshTokenExpiresAt =
      refreshToken && refreshExpiresIn > 0 ? new Date(Date.now() + refreshExpiresIn * 1000) : null;

    const grantedScopes = typeof tokenJson.scope === "string" && tokenJson.scope.trim()
      ? tokenJson.scope.trim().split(/[\s,]+/).filter(Boolean)
      : config.scopes;

    if (!grantedScopes.includes("w_member_social")) {
      throw new LinkedInServiceError(
        "LinkedIn did not grant the required w_member_social publishing permission.",
        403,
        "OAUTH_MISSING_SCOPE"
      );
    }

    // Retrieve verified member identity via OpenID Connect userinfo
    let userInfoRes: LinkedInHttpResponse;
    try {
      userInfoRes = await this.fetchFn(`${config.apiBaseUrl}/v2/userinfo`, {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(LINKEDIN_HTTP_TIMEOUT_MS)
      });
    } catch {
      throw new LinkedInServiceError("Network error while retrieving LinkedIn member identity", 502, "USERINFO_NETWORK_ERROR");
    }

    if (!userInfoRes.ok) {
      throw new LinkedInServiceError(
        "Failed to verify LinkedIn member identity (ensure openid and profile scopes are enabled).",
        userInfoRes.status === 401 ? 401 : 502,
        "USERINFO_FAILED"
      );
    }

    const userInfo = (await userInfoRes.json()) as {
      sub?: string;
      name?: string;
      given_name?: string;
      family_name?: string;
      email?: string;
      picture?: string;
    };

    if (!userInfo?.sub || !String(userInfo.sub).trim()) {
      throw new LinkedInServiceError("LinkedIn userinfo response missing member identifier (sub)", 502, "USERINFO_INVALID");
    }

    const linkedinMemberId = String(userInfo.sub).trim();
    const authorUrn = `urn:li:person:${linkedinMemberId}`;
    const displayName =
      userInfo.name?.trim() ||
      [userInfo.given_name, userInfo.family_name].filter(Boolean).join(" ").trim() ||
      "LinkedIn Member";

    const encryptedAccessToken = encrypt(accessToken);
    const encryptedRefreshToken = refreshToken ? encrypt(refreshToken) : null;
    const keyVersion = getKeyRing().primaryKeyId;

    const saved = await this.prisma.linkedInConnection.upsert({
      where: { userId: stateRecord.userId },
      create: {
        userId: stateRecord.userId,
        linkedinMemberId,
        authorUrn,
        displayName,
        email: userInfo.email?.trim() || null,
        profileImageUrl: userInfo.picture?.trim() || null,
        encryptedAccessToken,
        encryptedRefreshToken,
        keyVersion,
        scopes: grantedScopes,
        tokenExpiresAt,
        refreshTokenExpiresAt,
        status: "CONNECTED",
        disconnectedAt: null
      },
      update: {
        linkedinMemberId,
        authorUrn,
        displayName,
        email: userInfo.email?.trim() || null,
        profileImageUrl: userInfo.picture?.trim() || null,
        encryptedAccessToken,
        encryptedRefreshToken,
        keyVersion,
        scopes: grantedScopes,
        tokenExpiresAt,
        refreshTokenExpiresAt,
        status: "CONNECTED",
        disconnectedAt: null
      }
    });

    return {
      connection: this.toSafeConnection(saved),
      redirectAfter: stateRecord.redirectAfter || "/studio"
    };
  }

  public async getConnectionStatus(userId: string): Promise<SafeLinkedInConnection> {
    const conn = await this.prisma.linkedInConnection.findUnique({ where: { userId } });
    if (!conn) {
      return {
        connected: false,
        status: "DISCONNECTED",
        scopes: [],
        hasRefreshToken: false
      };
    }
    return this.toSafeConnection(conn);
  }

  public async disconnect(userId: string): Promise<SafeLinkedInConnection> {
    const existing = await this.prisma.linkedInConnection.findUnique({ where: { userId } });
    if (!existing) {
      return {
        connected: false,
        status: "DISCONNECTED",
        scopes: [],
        hasRefreshToken: false
      };
    }

    const updated = await this.prisma.linkedInConnection.update({
      where: { userId },
      data: {
        status: "DISCONNECTED",
        encryptedAccessToken: "",
        encryptedRefreshToken: null,
        scopes: [],
        disconnectedAt: new Date()
      }
    });

    return this.toSafeConnection(updated);
  }

  private toSafeConnection(conn: {
    status: LinkedInConnectionStatus;
    linkedinMemberId: string;
    authorUrn: string;
    displayName: string | null;
    email: string | null;
    profileImageUrl: string | null;
    scopes: string[];
    tokenExpiresAt: Date;
    encryptedRefreshToken: string | null;
    updatedAt: Date;
  }): SafeLinkedInConnection {
    const expired = conn.status === "CONNECTED" && conn.tokenExpiresAt.getTime() <= Date.now();
    const effectiveStatus: LinkedInConnectionStatus = expired ? "EXPIRED" : conn.status;
    const connected = effectiveStatus === "CONNECTED";

    return {
      connected,
      status: effectiveStatus,
      ...(conn.status !== "DISCONNECTED"
        ? {
            linkedinMemberId: conn.linkedinMemberId,
            authorUrn: conn.authorUrn,
            displayName: conn.displayName,
            email: conn.email,
            profileImageUrl: conn.profileImageUrl
          }
        : {}),
      scopes: conn.scopes,
      tokenExpiresAt: conn.tokenExpiresAt.toISOString(),
      hasRefreshToken: Boolean(conn.encryptedRefreshToken),
      updatedAt: conn.updatedAt.toISOString()
    };
  }

  private async getActiveCredentials(userId: string): Promise<{
    accessToken: string;
    authorUrn: string;
    scopes: string[];
    apiBaseUrl: string;
    apiVersion: string;
  }> {
    const conn = await this.prisma.linkedInConnection.findUnique({ where: { userId } });
    if (!conn || conn.status === "DISCONNECTED" || !conn.encryptedAccessToken) {
      throw new LinkedInServiceError("Connect your LinkedIn account before publishing.", 400, "LINKEDIN_NOT_CONNECTED");
    }
    if (conn.status === "REVOKED") {
      throw new LinkedInServiceError("LinkedIn access was revoked. Please reconnect LinkedIn.", 401, "LINKEDIN_REVOKED");
    }
    if (conn.status === "EXPIRED" || conn.tokenExpiresAt.getTime() <= Date.now()) {
      await this.prisma.linkedInConnection.update({
        where: { userId },
        data: { status: "EXPIRED" }
      }).catch(() => {});
      throw new LinkedInServiceError("LinkedIn access token has expired. Please reconnect LinkedIn.", 401, "LINKEDIN_TOKEN_EXPIRED");
    }
    if (!conn.scopes.includes("w_member_social")) {
      throw new LinkedInServiceError(
        "Connected LinkedIn account lacks w_member_social publishing permission.",
        403,
        "LINKEDIN_MISSING_SCOPE"
      );
    }

    let accessToken: string;
    try {
      accessToken = decrypt(conn.encryptedAccessToken);
    } catch {
      throw new LinkedInServiceError("Stored LinkedIn credentials could not be decrypted. Please reconnect.", 500, "TOKEN_DECRYPT_FAILED");
    }

    let config: LinkedInOAuthConfig;
    try {
      config = this.getConfig();
    } catch (err: any) {
      throw new LinkedInServiceError(err?.message || "LinkedIn API is not configured", 503, "LINKEDIN_NOT_CONFIGURED");
    }

    return {
      accessToken,
      authorUrn: conn.authorUrn,
      scopes: conn.scopes,
      apiBaseUrl: config.apiBaseUrl,
      apiVersion: config.apiVersion
    };
  }

  private async uploadImageToLinkedIn(params: {
    accessToken: string;
    authorUrn: string;
    apiBaseUrl: string;
    apiVersion: string;
    imageBuffer: Buffer;
    mimeType: string;
  }): Promise<string> {
    let initRes: LinkedInHttpResponse;
    try {
      initRes = await this.fetchFn(`${params.apiBaseUrl}/rest/images?action=initializeUpload`, {
        method: "POST",
        headers: this.getApiHeaders(params.accessToken, params.apiVersion, {
          "Content-Type": "application/json"
        }),
        body: JSON.stringify({
          initializeUploadRequest: {
            owner: params.authorUrn
          }
        }),
        signal: AbortSignal.timeout(LINKEDIN_HTTP_TIMEOUT_MS)
      });
    } catch {
      throw new LinkedInServiceError("Network timeout while initializing LinkedIn image upload", 504, "LINKEDIN_IMAGE_INIT_TIMEOUT");
    }

    if (!initRes.ok) {
      const errText = await initRes.text().catch(() => "");
      throw new LinkedInServiceError(
        sanitizeLinkedInError(initRes.status, errText),
        initRes.status === 401 || initRes.status === 403 || initRes.status === 429 ? initRes.status : 502,
        "LINKEDIN_IMAGE_INIT_FAILED"
      );
    }

    const initJson = (await initRes.json()) as {
      value?: { uploadUrl?: string; image?: string };
    };
    const uploadUrl = initJson?.value?.uploadUrl;
    const imageUrn = initJson?.value?.image;

    if (!uploadUrl || !imageUrn) {
      throw new LinkedInServiceError("LinkedIn initializeUpload response missing uploadUrl or image URN", 502, "LINKEDIN_IMAGE_INIT_INVALID");
    }

    let putRes: LinkedInHttpResponse;
    try {
      putRes = await this.fetchFn(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": params.mimeType,
          Authorization: `Bearer ${params.accessToken}`
        },
        body: new Uint8Array(params.imageBuffer),
        signal: AbortSignal.timeout(LINKEDIN_HTTP_TIMEOUT_MS)
      });
    } catch {
      throw new LinkedInServiceError("Network timeout while uploading image bytes to LinkedIn", 504, "LINKEDIN_IMAGE_UPLOAD_TIMEOUT");
    }

    if (!putRes.ok) {
      throw new LinkedInServiceError(
        `LinkedIn image upload failed with HTTP ${putRes.status}`,
        putRes.status === 401 || putRes.status === 403 || putRes.status === 429 ? putRes.status : 502,
        "LINKEDIN_IMAGE_UPLOAD_FAILED"
      );
    }

    return imageUrn;
  }

  /**
   * Publishes an approved draft (text-only or with verified image) to the user's LinkedIn account
   * using LinkedIn's official Posts API (`POST /rest/posts`).
   */
  public async publishPost(input: {
    userId: string;
    generationJobId?: string;
    title: string;
    body: string;
    hashtags: string[];
    includeImage?: boolean;
    idempotencyKey: string;
    confirmed: boolean;
  }): Promise<{ record: any; deduplicated: boolean }> {
    if (!input.confirmed) {
      throw new LinkedInServiceError("Explicit user confirmation is required before publishing to LinkedIn.", 400, "CONFIRMATION_REQUIRED");
    }

    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey || idempotencyKey.length < 8) {
      throw new LinkedInServiceError("Valid idempotencyKey (min 8 chars) is required", 400, "INVALID_IDEMPOTENCY_KEY");
    }

    // Check idempotency record before contacting LinkedIn
    const existing = await this.prisma.linkedInPublishRecord.findUnique({
      where: { userId_idempotencyKey: { userId: input.userId, idempotencyKey } }
    });
    if (existing) {
      if (existing.status === "PUBLISHED") {
        return { record: existing, deduplicated: true };
      }
      if (existing.status === "PUBLISHING") {
        throw new LinkedInServiceError("A LinkedIn publish request with this idempotency key is already in progress.", 409, "PUBLISH_IN_PROGRESS");
      }
    }

    const commentary = formatLinkedInCommentary(input.title, input.body, input.hashtags);
    const creds = await this.getActiveCredentials(input.userId);

    // Validate draft & image ownership if linked to a generation job
    let generatedPostId: string | null = null;
    let imageStorageKey: string | null = null;
    let imageBuffer: Buffer | null = null;
    let imageMimeType = "image/png";

    if (input.generationJobId) {
      const job = await this.prisma.generationJob.findFirst({
        where: { id: input.generationJobId, userId: input.userId },
        include: { post: true, images: { orderBy: { variationIndex: "asc" } } }
      });
      if (!job) {
        throw new LinkedInServiceError("Generation job not found", 404, "JOB_NOT_FOUND");
      }
      generatedPostId = job.post?.id ?? null;

      if (input.includeImage) {
        const selectedId = job.post?.selectedImageId;
        const targetImg =
          (selectedId ? job.images.find((i) => i.id === selectedId && i.status === "READY") : undefined) ??
          job.images.find((i) => i.status === "READY");

        if (!targetImg) {
          throw new LinkedInServiceError("No READY image found for this draft", 400, "IMAGE_NOT_READY");
        }
        imageStorageKey = targetImg.storageKey;
        const downloaded = await this.storage.getObject(targetImg.storageKey);
        const validated = validateImageBuffer(downloaded.buffer, targetImg.mimeType || downloaded.contentType);
        imageBuffer = downloaded.buffer;
        imageMimeType = validated.mimeType;
      }
    }

    // Persist PUBLISHING record first
    const publishRecord = existing
      ? await this.prisma.linkedInPublishRecord.update({
          where: { id: existing.id },
          data: {
            status: "PUBLISHING",
            title: input.title.trim(),
            body: input.body.trim(),
            hashtags: input.hashtags,
            imageStorageKey,
            errorMessage: null
          }
        })
      : await this.prisma.linkedInPublishRecord.create({
          data: {
            userId: input.userId,
            generatedPostId,
            jobId: input.generationJobId ?? null,
            idempotencyKey,
            authorUrn: creds.authorUrn,
            title: input.title.trim(),
            body: input.body.trim(),
            hashtags: input.hashtags,
            imageStorageKey,
            status: "PUBLISHING"
          }
        });

    try {
      let linkedinImageUrn: string | null = null;
      if (imageBuffer) {
        linkedinImageUrn = await this.uploadImageToLinkedIn({
          accessToken: creds.accessToken,
          authorUrn: creds.authorUrn,
          apiBaseUrl: creds.apiBaseUrl,
          apiVersion: creds.apiVersion,
          imageBuffer,
          mimeType: imageMimeType
        });
      }

      const postPayload: Record<string, unknown> = {
        author: creds.authorUrn,
        commentary,
        visibility: "PUBLIC",
        distribution: {
          feedDistribution: "MAIN_FEED",
          targetEntities: [],
          thirdPartyDistributionChannels: []
        },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false
      };

      if (linkedinImageUrn) {
        postPayload.content = {
          media: {
            title: input.title.trim().slice(0, 200) || "LinkedIn Post Image",
            id: linkedinImageUrn
          }
        };
      }

      let postRes: LinkedInHttpResponse;
      try {
        postRes = await this.fetchFn(`${creds.apiBaseUrl}/rest/posts`, {
          method: "POST",
          headers: this.getApiHeaders(creds.accessToken, creds.apiVersion, {
            "Content-Type": "application/json"
          }),
          body: JSON.stringify(postPayload),
          signal: AbortSignal.timeout(LINKEDIN_HTTP_TIMEOUT_MS)
        });
      } catch {
        throw new LinkedInServiceError("Network timeout while publishing to LinkedIn Posts API", 504, "LINKEDIN_PUBLISH_TIMEOUT");
      }

      if (!postRes.ok) {
        const errText = await postRes.text().catch(() => "");
        if (postRes.status === 401) {
          await this.prisma.linkedInConnection.update({
            where: { userId: input.userId },
            data: { status: "EXPIRED" }
          }).catch(() => {});
        }
        throw new LinkedInServiceError(
          sanitizeLinkedInError(postRes.status, errText),
          postRes.status === 401 || postRes.status === 403 || postRes.status === 429 ? postRes.status : 502,
          `LINKEDIN_HTTP_${postRes.status}`
        );
      }

      const restliId = postRes.headers.get("x-restli-id")?.trim() || null;
      let fallbackId: string | null = null;
      if (!restliId) {
        const bodyText = await postRes.text().catch(() => "");
        try {
          const parsed = JSON.parse(bodyText);
          if (typeof parsed?.id === "string" && parsed.id.trim()) {
            fallbackId = parsed.id.trim();
          }
        } catch {
          // LinkedIn Posts API returns 201 Created with empty body and x-restli-id header
        }
      }

      const linkedinPostUrn = restliId || fallbackId;
      if (!linkedinPostUrn) {
        throw new LinkedInServiceError("LinkedIn did not return a confirmed post identifier", 502, "LINKEDIN_MISSING_POST_ID");
      }

      const linkedinPostUrl = buildLinkedInPostUrl(linkedinPostUrn);
      const updated = await this.prisma.linkedInPublishRecord.update({
        where: { id: publishRecord.id },
        data: {
          status: "PUBLISHED",
          linkedinImageUrn,
          linkedinPostUrn,
          linkedinPostUrl,
          publishedAt: new Date(),
          errorMessage: null
        }
      });

      return { record: updated, deduplicated: false };
    } catch (err: any) {
      const sanitizedMsg = err instanceof LinkedInServiceError ? err.message : "Failed to publish post to LinkedIn";
      await this.prisma.linkedInPublishRecord.update({
        where: { id: publishRecord.id },
        data: {
          status: "PUBLISH_FAILED" as LinkedInPublishStatus,
          errorMessage: sanitizedMsg
        }
      }).catch(() => {});

      if (err instanceof LinkedInServiceError) throw err;
      throw new LinkedInServiceError(sanitizedMsg, 502, "LINKEDIN_PUBLISH_FAILED");
    }
  }

  public async listPublishHistory(userId: string) {
    return this.prisma.linkedInPublishRecord.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 30
    });
  }

  public async getPublishRecord(userId: string, recordId: string) {
    return this.prisma.linkedInPublishRecord.findFirst({
      where: { id: recordId, userId }
    });
  }
}

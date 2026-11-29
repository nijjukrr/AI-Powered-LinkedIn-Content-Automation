import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getS3Config, getPublicApiBaseUrl, isProduction, type S3StorageConfig } from "../config/env.js";

export const ALLOWED_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB per image
export const MIN_IMAGE_BYTES = 64;
export const MAX_IMAGE_DIMENSION = 4096;
export const USER_IMAGE_QUOTA_BYTES = 50 * 1024 * 1024; // 50 MB per user
export const PRESIGNED_URL_TTL_SECONDS = 300; // 5 minutes (preview GET)
export const PRESIGNED_UPLOAD_TTL_SECONDS = 900; // 15 minutes (covers AI generation + retries before PUT)

export class StorageConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageConfigurationError";
  }
}

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageValidationError";
  }
}

export interface ValidatedImageMeta {
  mimeType: AllowedImageMimeType;
  sizeBytes: number;
  width: number;
  height: number;
}

/**
 * Verifies image magic bytes, size bounds, and parses dimensions (PNG, JPEG, WebP).
 */
export function validateImageBuffer(
  buffer: Buffer,
  declaredMimeType?: string
): ValidatedImageMeta {
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_IMAGE_BYTES) {
    throw new ImageValidationError("Image data is empty or below minimum valid size");
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new ImageValidationError(`Image exceeds maximum allowed size of ${MAX_IMAGE_BYTES} bytes`);
  }

  let detectedMime: AllowedImageMimeType | null = null;
  let width = 0;
  let height = 0;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offsets 16..23
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    detectedMime = "image/png";
    width = buffer.readUInt32BE(16);
    height = buffer.readUInt32BE(20);
  }
  // JPEG: FF D8 FF ... SOF0/SOF2 marker
  else if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    detectedMime = "image/jpeg";
    const dims = parseJpegDimensions(buffer);
    width = dims.width;
    height = dims.height;
  }
  // WebP: "RIFF" .... "WEBP"
  else if (
    buffer.length >= 30 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    detectedMime = "image/webp";
    const dims = parseWebpDimensions(buffer);
    width = dims.width;
    height = dims.height;
  }

  if (!detectedMime) {
    throw new ImageValidationError("Unsupported or corrupted image signature (allowed: PNG, JPEG, WebP)");
  }

  if (declaredMimeType && declaredMimeType.toLowerCase() !== detectedMime) {
    // Allow image/jpg alias for image/jpeg
    const normalizedDeclared = declaredMimeType.toLowerCase() === "image/jpg" ? "image/jpeg" : declaredMimeType.toLowerCase();
    if (normalizedDeclared !== detectedMime) {
      throw new ImageValidationError(`Image MIME mismatch: declared ${declaredMimeType}, detected ${detectedMime}`);
    }
  }

  if (width <= 0 || height <= 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new ImageValidationError(
      `Invalid image dimensions ${width}x${height} (allowed: 1..${MAX_IMAGE_DIMENSION}px)`
    );
  }

  return {
    mimeType: detectedMime,
    sizeBytes: buffer.length,
    width,
    height
  };
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } {
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(offset + 2);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (offset + 9 <= buf.length) {
        return {
          height: buf.readUInt16BE(offset + 5),
          width: buf.readUInt16BE(offset + 7)
        };
      }
      break;
    }
    if (segLen < 2) break;
    offset += 2 + segLen;
  }
  return { width: 1024, height: 1024 };
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } {
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8X" && buf.length >= 30) {
    const w = 1 + buf.readUIntLE(24, 3);
    const h = 1 + buf.readUIntLE(27, 3);
    return { width: w, height: h };
  }
  if (chunk === "VP8 " && buf.length >= 30) {
    const w = buf.readUInt16LE(26) & 0x3fff;
    const h = buf.readUInt16LE(28) & 0x3fff;
    return { width: w, height: h };
  }
  return { width: 1024, height: 1024 };
}

export interface StorageServiceOptions {
  s3Config?: S3StorageConfig | null;
  localDevDir?: string;
  allowLocalFallback?: boolean;
  signingSecret?: string;
}

/**
 * Private Object Storage Service using @aws-sdk/client-s3 (forcePathStyle: true)
 * for Neon S3-Compatible Storage, with strict fail-closed behavior in production
 * and isolated local-disk fallback for dev/test only.
 */
export class StorageService {
  private s3Client: S3Client | null = null;
  private s3Config: S3StorageConfig | null;
  private localDevDir: string;
  private allowLocalFallback: boolean;
  private localSigningSecret: string;

  constructor(options?: StorageServiceOptions) {
    this.s3Config = options?.s3Config !== undefined ? options.s3Config : getS3Config();
    this.allowLocalFallback = options?.allowLocalFallback ?? !isProduction();
    this.localDevDir =
      options?.localDevDir ||
      process.env.LOCAL_STORAGE_DIR?.trim() ||
      path.join(os.tmpdir(), "linkedin-studio-m3-dev-storage");
    this.localSigningSecret =
      options?.signingSecret ||
      process.env.JWT_SECRET?.trim() ||
      "dev-only-ephemeral-storage-hmac-key-32chars";

    if (this.s3Config) {
      this.s3Client = new S3Client({
        endpoint: this.s3Config.endpoint,
        region: this.s3Config.region,
        forcePathStyle: true,
        requestChecksumCalculation: "WHEN_REQUIRED",
        credentials: {
          accessKeyId: this.s3Config.accessKeyId,
          secretAccessKey: this.s3Config.secretAccessKey
        }
      });
    } else if (!this.allowLocalFallback) {
      throw new StorageConfigurationError(
        "Neon S3 Object Storage is not configured; local disk fallback is prohibited in production."
      );
    }
  }

  public isS3Configured(): boolean {
    return Boolean(this.s3Client && this.s3Config);
  }

  /**
   * Returns non-secret S3 client configuration metadata for diagnostics and tests.
   */
  public getS3ClientOptionsSummary(): {
    configured: boolean;
    endpoint?: string;
    region?: string;
    bucketName?: string;
    forcePathStyle?: boolean;
    requestChecksumCalculation?: string;
  } {
    if (!this.s3Config) return { configured: false };
    return {
      configured: true,
      endpoint: this.s3Config.endpoint,
      region: this.s3Config.region,
      bucketName: this.s3Config.bucketName,
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED"
    };
  }

  public buildObjectKey(
    userId: string,
    jobId: string,
    variationIndex: 1 | 2,
    mimeType: AllowedImageMimeType = "image/png"
  ): string {
    const ext = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/webp" ? "webp" : "png";
    const safeUser = userId.replace(/[^a-zA-Z0-9_-]/g, "");
    const safeJob = jobId.replace(/[^a-zA-Z0-9_-]/g, "");
    return `generations/${safeUser}/${safeJob}/variation-${variationIndex}.${ext}`;
  }

  public async createPresignedUploadUrl(
    key: string,
    contentType: AllowedImageMimeType = "image/png",
    expiresInSeconds: number = PRESIGNED_URL_TTL_SECONDS
  ): Promise<string> {
    if (this.s3Client && this.s3Config) {
      const command = new PutObjectCommand({
        Bucket: this.s3Config.bucketName,
        Key: key,
        ContentType: contentType
      });
      return getSignedUrl(this.s3Client, command, { expiresIn: expiresInSeconds });
    }

    if (!this.allowLocalFallback) {
      throw new StorageConfigurationError("S3 Object Storage unavailable in production");
    }

    // Isolated dev/test local presigned PUT URL
    const exp = Date.now() + expiresInSeconds * 1000;
    const sig = this.signLocalToken("PUT", key, contentType, exp);
    const params = new URLSearchParams({
      key,
      contentType,
      exp: String(exp),
      sig
    });
    return `${getPublicApiBaseUrl()}/api/storage/dev-upload?${params.toString()}`;
  }

  public async createPresignedPreviewUrl(
    key: string,
    expiresInSeconds: number = PRESIGNED_URL_TTL_SECONDS
  ): Promise<string | null> {
    if (this.s3Client && this.s3Config) {
      const command = new GetObjectCommand({
        Bucket: this.s3Config.bucketName,
        Key: key
      });
      return getSignedUrl(this.s3Client, command, { expiresIn: expiresInSeconds });
    }
    return null;
  }

  public signLocalToken(method: string, key: string, contentType: string, exp: number): string {
    return crypto
      .createHmac("sha256", this.localSigningSecret)
      .update(`${method}:${key}:${contentType}:${exp}`)
      .digest("hex");
  }

  public verifyLocalToken(method: string, key: string, contentType: string, exp: number, sig: string): boolean {
    if (!sig || Date.now() > exp) return false;
    const expected = this.signLocalToken(method, key, contentType, exp);
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  public async putObject(key: string, buffer: Buffer, contentType: AllowedImageMimeType): Promise<void> {
    if (this.s3Client && this.s3Config) {
      await this.s3Client.send(
        new PutObjectCommand({
          Bucket: this.s3Config.bucketName,
          Key: key,
          Body: buffer,
          ContentType: contentType
        })
      );
      return;
    }

    if (!this.allowLocalFallback) {
      throw new StorageConfigurationError("S3 Object Storage unavailable in production");
    }

    const filePath = this.resolveSafeLocalPath(key);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, buffer);
  }

  public async getObject(key: string): Promise<{ buffer: Buffer; contentType?: string }> {
    if (this.s3Client && this.s3Config) {
      const res = await this.s3Client.send(
        new GetObjectCommand({
          Bucket: this.s3Config.bucketName,
          Key: key
        })
      );
      if (!res.Body) {
        throw new ImageValidationError(`Object body missing for key: ${key}`);
      }
      const bytes = await res.Body.transformToByteArray();
      return {
        buffer: Buffer.from(bytes),
        contentType: res.ContentType
      };
    }

    if (!this.allowLocalFallback) {
      throw new StorageConfigurationError("S3 Object Storage unavailable in production");
    }

    const filePath = this.resolveSafeLocalPath(key);
    if (!fs.existsSync(filePath)) {
      throw new ImageValidationError(`Stored image not found for key: ${key}`);
    }
    return {
      buffer: fs.readFileSync(filePath)
    };
  }

  public async verifyUploadedObject(key: string, expectedMimeType?: string): Promise<ValidatedImageMeta> {
    const { buffer, contentType } = await this.getObject(key);
    return validateImageBuffer(buffer, expectedMimeType || contentType);
  }

  public async deleteObject(key: string): Promise<void> {
    if (this.s3Client && this.s3Config) {
      await this.s3Client.send(
        new DeleteObjectCommand({
          Bucket: this.s3Config.bucketName,
          Key: key
        })
      );
      return;
    }

    if (!this.allowLocalFallback) return;
    const filePath = this.resolveSafeLocalPath(key);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  private resolveSafeLocalPath(key: string): string {
    const normalized = path.normalize(key).replace(/^(\.\.(\/|\\|$))+/, "");
    const resolved = path.resolve(this.localDevDir, normalized);
    const root = path.resolve(this.localDevDir);
    if (!resolved.startsWith(root + path.sep) && resolved !== root) {
      throw new ImageValidationError("Invalid storage key path");
    }
    return resolved;
  }
}

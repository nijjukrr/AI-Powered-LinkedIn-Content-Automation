import { PrismaClient } from "@prisma/client";

export interface NonceValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Service managing persistent atomic nonce storage in PostgreSQL to guarantee
 * replay protection across multiple server instances and processes.
 */
export class NonceService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Atomically records a nonce with a designated source and TTL.
   * Leverages PostgreSQL's primary key constraint for atomic uniqueness.
   *
   * @param nonce Cryptographically unique nonce string
   * @param source Identifying source tag (e.g. "n8n_trigger", "webhook_inbound")
   * @param ttlMs Time-to-live in milliseconds (defaults to 5 minutes)
   */
  async recordAndVerifyNonce(
    nonce: string,
    source: string,
    ttlMs: number = 5 * 60 * 1000
  ): Promise<NonceValidationResult> {
    if (!nonce || typeof nonce !== "string" || nonce.trim().length === 0) {
      return { valid: false, reason: "Missing or invalid nonce" };
    }

    const expiresAt = new Date(Date.now() + ttlMs);

    try {
      await this.prisma.webhookNonce.create({
        data: {
          nonce: nonce.trim(),
          source: source.trim(),
          expiresAt
        }
      });

      return { valid: true };
    } catch (error: any) {
      // Prisma P2002 indicates Unique Constraint Violation
      if (error && error.code === "P2002") {
        return {
          valid: false,
          reason: "Nonce has already been used (replay attempt detected)"
        };
      }
      throw error;
    }
  }

  /**
   * Cleans up expired nonce records from the database.
   */
  async cleanupExpiredNonces(): Promise<number> {
    const result = await this.prisma.webhookNonce.deleteMany({
      where: {
        expiresAt: {
          lt: new Date()
        }
      }
    });

    return result.count;
  }
}

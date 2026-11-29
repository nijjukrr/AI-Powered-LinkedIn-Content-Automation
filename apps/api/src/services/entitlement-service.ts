import type { PrismaClient, EntitlementStatus } from "@prisma/client";

export class EntitlementError extends Error {
  constructor(
    message: string,
    public readonly code: "ALREADY_CONSUMED" | "ALREADY_RESERVED" | "INVALID_TRANSITION",
    public readonly statusCode: number = 409
  ) {
    super(message);
    this.name = "EntitlementError";
  }
}

export const ENTITLEMENT_TRANSITIONS: Record<EntitlementStatus, EntitlementStatus[]> = {
  AVAILABLE: ["RESERVED"],
  RESERVED: ["CONSUMED", "AVAILABLE"],
  CONSUMED: [] // Terminal: a consumed free generation is never refunded
};

export function canTransitionEntitlement(from: EntitlementStatus, to: EntitlementStatus): boolean {
  return ENTITLEMENT_TRANSITIONS[from]?.includes(to) ?? false;
}

export class EntitlementService {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Ensures a user's entitlement record exists and returns its current state.
   */
  async getOrCreateEntitlement(userId: string) {
    return this.prisma.freeGenerationEntitlement.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        status: "AVAILABLE"
      }
    });
  }

  /**
   * Atomically reserves the user's one-time free entitlement for a specific jobId.
   * Uses a conditional WHERE clause inside a transaction so concurrent requests
   * cannot both reserve or bypass the one-time limit.
   */
  async reserveForJob(userId: string, jobId: string) {
    return this.prisma.$transaction(async (tx) => {
      // Ensure row exists
      await tx.freeGenerationEntitlement.upsert({
        where: { userId },
        update: {},
        create: { userId, status: "AVAILABLE" }
      });

      const now = new Date();
      const updated = await tx.freeGenerationEntitlement.updateMany({
        where: {
          userId,
          status: "AVAILABLE"
        },
        data: {
          status: "RESERVED",
          reservedJobId: jobId,
          reservedAt: now,
          lastFailureReason: null
        }
      });

      if (updated.count === 0) {
        const current = await tx.freeGenerationEntitlement.findUnique({ where: { userId } });
        if (current?.status === "CONSUMED") {
          throw new EntitlementError(
            "Your one-time free generation has already been used. Configure your OpenAI and Gemini API keys to continue.",
            "ALREADY_CONSUMED",
            403
          );
        }
        throw new EntitlementError(
          "A free generation is already reserved or in progress. Complete or retry the existing job.",
          "ALREADY_RESERVED",
          409
        );
      }

      return tx.freeGenerationEntitlement.findUniqueOrThrow({ where: { userId } });
    });
  }

  /**
   * Transitions RESERVED -> CONSUMED once a job completes with 1 post + 2 valid images.
   */
  async consumeForJob(userId: string, jobId: string) {
    const updated = await this.prisma.freeGenerationEntitlement.updateMany({
      where: {
        userId,
        status: "RESERVED",
        reservedJobId: jobId
      },
      data: {
        status: "CONSUMED",
        consumedAt: new Date(),
        lastFailureReason: null
      }
    });

    if (updated.count === 0) {
      const current = await this.prisma.freeGenerationEntitlement.findUnique({ where: { userId } });
      if (current?.status === "CONSUMED" && current.reservedJobId === jobId) {
        return current; // Idempotent completion
      }
      throw new EntitlementError(
        "Cannot consume entitlement: not reserved for this job",
        "INVALID_TRANSITION",
        409
      );
    }

    return this.prisma.freeGenerationEntitlement.findUniqueOrThrow({ where: { userId } });
  }

  /**
   * Refunds RESERVED -> AVAILABLE on terminal failure when no post/images were delivered.
   * Strictly refuses to refund CONSUMED entitlements.
   */
  async refundForJob(userId: string, jobId: string, reason: string) {
    const current = await this.prisma.freeGenerationEntitlement.findUnique({ where: { userId } });
    if (!current) return null;
    if (current.status === "CONSUMED") {
      throw new EntitlementError(
        "Cannot refund an already consumed free generation",
        "INVALID_TRANSITION",
        409
      );
    }

    const updated = await this.prisma.freeGenerationEntitlement.updateMany({
      where: {
        userId,
        status: "RESERVED",
        reservedJobId: jobId
      },
      data: {
        status: "AVAILABLE",
        reservedJobId: null,
        reservedAt: null,
        refundedAt: new Date(),
        lastFailureReason: reason.slice(0, 1000)
      }
    });

    if (updated.count === 0) {
      return current;
    }
    return this.prisma.freeGenerationEntitlement.findUniqueOrThrow({ where: { userId } });
  }
}

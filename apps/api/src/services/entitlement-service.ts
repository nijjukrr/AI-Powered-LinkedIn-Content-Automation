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
   * Reconciles a RESERVED entitlement whose backing job either completed without
   * updating entitlement, failed without outputs, or exceeded its reservation lease
   * (e.g., backend crash or lost n8n callback).
   * Never refunds while a valid execution is still within its reservedUntil lease.
   */
  async reconcileStaleReservation(userId: string, now: Date = new Date()) {
    const current = await this.prisma.freeGenerationEntitlement.findUnique({ where: { userId } });
    if (!current || current.status !== "RESERVED" || !current.reservedJobId) {
      return current;
    }

    const job = await this.prisma.generationJob.findUnique({
      where: { id: current.reservedJobId },
      include: { post: true }
    });

    // Catch-up: job completed but entitlement stayed RESERVED
    if (job && job.status === "COMPLETED") {
      await this.prisma.freeGenerationEntitlement.updateMany({
        where: { userId, status: "RESERVED", reservedJobId: job.id },
        data: { status: "CONSUMED", consumedAt: job.completedAt ?? now, lastFailureReason: null }
      });
      return this.prisma.freeGenerationEntitlement.findUnique({ where: { userId } });
    }

    const leaseExpired = Boolean(job?.reservedUntil && job.reservedUntil.getTime() < now.getTime());
    const isOrphanOrFailed = !job || (job.status === "FAILED" && !job.post);
    const isStaleInFlight =
      Boolean(job) &&
      (job!.status === "PENDING" || job!.status === "DISPATCHED") &&
      !job!.post &&
      leaseExpired;

    if (!isOrphanOrFailed && !isStaleInFlight) {
      // Active execution within lease or partial output awaiting retry/abandon
      return current;
    }

    const reason = isOrphanOrFailed
      ? "Reconciled failed or orphaned free generation job"
      : "Generation reservation lease expired without callback; entitlement refunded";

    return this.prisma.$transaction(async (tx) => {
      const refunded = await tx.freeGenerationEntitlement.updateMany({
        where: {
          userId,
          status: "RESERVED",
          reservedJobId: current.reservedJobId
        },
        data: {
          status: "AVAILABLE",
          reservedJobId: null,
          reservedAt: null,
          refundedAt: now,
          lastFailureReason: reason
        }
      });

      if (refunded.count > 0 && job && (job.status === "PENDING" || job.status === "DISPATCHED")) {
        await tx.generationJob.update({
          where: { id: job.id },
          data: { status: "FAILED", errorMessage: reason }
        });
      }

      return tx.freeGenerationEntitlement.findUnique({ where: { userId } });
    });
  }

  /**
   * Ensures a user's entitlement record exists, reconciles any stale lease, and returns its current state.
   */
  async getOrCreateEntitlement(userId: string) {
    await this.prisma.freeGenerationEntitlement.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        status: "AVAILABLE"
      }
    });
    const reconciled = await this.reconcileStaleReservation(userId);
    return reconciled ?? this.prisma.freeGenerationEntitlement.findUniqueOrThrow({ where: { userId } });
  }

  /**
   * Atomically reserves the user's one-time free entitlement for a specific jobId.
   * Reconciles any expired stale reservation first, then uses a conditional WHERE clause
   * inside a transaction so concurrent requests cannot both reserve or bypass the one-time limit.
   */
  async reserveForJob(userId: string, jobId: string) {
    await this.reconcileStaleReservation(userId);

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

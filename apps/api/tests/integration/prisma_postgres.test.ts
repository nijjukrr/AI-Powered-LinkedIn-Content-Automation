import assert from "node:assert/strict";
import { describe, it, before, after } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import { NonceService } from "../../src/services/nonce-service.js";

// Ensure JWT secret is set
process.env.JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";

import app from "../../src/app.js";

const JWT_SECRET = process.env.JWT_SECRET;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN ?? "http://localhost:5173";

/**
 * Genuine Prisma PostgreSQL & API Authorization Integration Test Suite
 *
 * Connects directly via PrismaClient to the live PostgreSQL instance configured
 * in the environment (e.g. GitHub Actions PostgreSQL container) and executes:
 * 1. Database-level CRUD and foreign key integrity.
 * 2. Cross-user isolation at database level (query filters).
 * 3. Comprehensive real Express + Supertest + PostgreSQL integration tests:
 *    - Unauthenticated requests return HTTP 401.
 *    - Invalid Bearer tokens return HTTP 401.
 *    - Expired Bearer tokens return HTTP 401.
 *    - Valid HttpOnly cookie authentication works for protected resources.
 *    - Cookie-authenticated state mutations strictly enforce the CSRF Origin policy.
 *    - Malicious client cannot impersonate another user by supplying a userId in request data.
 *    - User ownership restrictions remain effective for every schedule CRUD operation.
 * 4. Resilient database cleanup with tracked entity IDs and email prefix sweeps.
 *
 * In CI (where REQUIRE_LIVE_DATABASE === "true"), unavailability of the database
 * immediately fails the test run.
 */
describe("Live PostgreSQL Integration & API Authorization Suite", () => {
  const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  const requireLiveDatabase = process.env.REQUIRE_LIVE_DATABASE === "true";
  let prisma: PrismaClient | null = null;
  let isDatabaseAvailable = false;

  const testRunNonce = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const testEmailPrefix = `test_runner_${testRunNonce}`;
  const createdUserIds = new Set<string>();
  const createdScheduleIds = new Set<string>();

  const testUserAEmail = `${testEmailPrefix}_user_a@example.com`;
  const testUserBEmail = `${testEmailPrefix}_user_b@example.com`;
  let userAId: string;
  let userBId: string;
  let scheduleAId: string;

  let tokenUserA: string;
  let tokenUserB: string;

  before(async () => {
    if (!databaseUrl || databaseUrl.includes("USER:PASSWORD")) {
      if (requireLiveDatabase) {
        throw new Error("DATABASE_URL or TEST_DATABASE_URL is not configured, but REQUIRE_LIVE_DATABASE is set to true.");
      }
      console.warn("Skipping live database integration tests: No valid PostgreSQL URL in environment.");
      return;
    }

    try {
      prisma = new PrismaClient({
        datasources: { db: { url: databaseUrl } }
      });
      // Execute raw query to probe actual PostgreSQL connectivity
      await prisma.$executeRawUnsafe("SELECT 1;");
      isDatabaseAvailable = true;
    } catch (error) {
      if (requireLiveDatabase) {
        throw new Error(`Mandatory PostgreSQL database unreachable at ${databaseUrl}: ${(error as Error).message}`);
      }
      console.warn(`PostgreSQL integration test database unreachable:`, (error as Error).message);
      if (prisma) {
        await prisma.$disconnect().catch(() => {});
        prisma = null;
      }
    }
  });

  after(async () => {
    if (prisma && isDatabaseAvailable) {
      // Resilient cleanup: delete tracked schedules and users, plus prefix sweep for partial setups
      try {
        if (createdScheduleIds.size > 0) {
          await prisma.publishingSchedule.deleteMany({
            where: { id: { in: Array.from(createdScheduleIds) } }
          }).catch(() => {});
        }
        if (createdUserIds.size > 0) {
          await prisma.user.deleteMany({
            where: { id: { in: Array.from(createdUserIds) } }
          }).catch(() => {});
        }
        // Sweep any orphaned test accounts matching this specific run prefix
        await prisma.user.deleteMany({
          where: { email: { startsWith: testEmailPrefix } }
        }).catch(() => {});
      } catch (err) {
        console.error("Error during integration test data teardown:", err);
      } finally {
        await prisma.$disconnect();
      }
    }
  });

  it("verifies live PostgreSQL connectivity", (t) => {
    if (!isDatabaseAvailable) {
      if (requireLiveDatabase) assert.fail("Live database is strictly required in this environment but unavailable.");
      t.skip("No live PostgreSQL instance available in current environment. Blocked: Docker / psql auth not configured locally.");
      return;
    }
    assert.ok(prisma, "PrismaClient instance must be initialized when database is available");
    assert.equal(isDatabaseAvailable, true);
  });

  it("verifies all expected tables, indexes, enums, and foreign keys in PostgreSQL", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    // Verify all tables created by migrations
    const tables: Array<{ table_name: string }> = await prisma.$queryRaw`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `;
    const tableNames = tables.map(r => r.table_name);
    assert.ok(tableNames.includes("User"), "User table must exist in public schema");
    assert.ok(tableNames.includes("Post"), "Post table must exist in public schema");
    assert.ok(tableNames.includes("PublishingSchedule"), "PublishingSchedule table must exist in public schema");
    assert.ok(tableNames.includes("AutomationExecution"), "AutomationExecution table must exist in public schema");
    assert.ok(tableNames.includes("WebhookNonce"), "WebhookNonce table must exist in public schema");
    assert.ok(tableNames.includes("_prisma_migrations"), "_prisma_migrations tracking table must exist");

    // Verify enums
    const enums: Array<{ typname: string }> = await prisma.$queryRaw`
      SELECT typname FROM pg_type WHERE typname IN ('PostStatus', 'PublishingMode')
    `;
    const enumNames = enums.map(r => r.typname);
    assert.ok(enumNames.includes("PostStatus"), "PostStatus enum must exist in database");
    assert.ok(enumNames.includes("PublishingMode"), "PublishingMode enum must exist in database");

    // Verify indexes
    const indexes: Array<{ indexname: string }> = await prisma.$queryRaw`
      SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
    `;
    const indexNames = indexes.map(r => r.indexname);
    assert.ok(indexNames.includes("User_email_key"), "User_email_key index must exist");
    assert.ok(indexNames.includes("Post_userId_status_idx"), "Post_userId_status_idx index must exist");
    assert.ok(indexNames.includes("Post_scheduledAt_idx"), "Post_scheduledAt_idx index must exist");
    assert.ok(indexNames.includes("PublishingSchedule_userId_enabled_idx"), "PublishingSchedule_userId_enabled_idx index must exist");

    // Verify foreign keys
    const fks: Array<{ table_name: string; column_name: string; foreign_table_name: string }> = await prisma.$queryRaw`
      SELECT tc.table_name, kcu.column_name, ccu.table_name AS foreign_table_name
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
    `;
    const postUserFk = fks.find(f => f.table_name === "Post" && f.column_name === "userId" && f.foreign_table_name === "User");
    const schedUserFk = fks.find(f => f.table_name === "PublishingSchedule" && f.column_name === "userId" && f.foreign_table_name === "User");
    assert.ok(postUserFk, "Post.userId -> User foreign key must exist");
    assert.ok(schedUserFk, "PublishingSchedule.userId -> User foreign key must exist");
  });

  it("creates real User and PublishingSchedule records in PostgreSQL", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const userA = await prisma.user.create({
      data: {
        email: testUserAEmail,
        passwordHash: "$2a$12$e80/KkS...",
        displayName: "Live Test User A"
      }
    });
    userAId = userA.id;
    createdUserIds.add(userA.id);
    tokenUserA = jwt.sign({}, JWT_SECRET, { subject: userAId, expiresIn: "1h" });
    assert.ok(userA.id);

    const userB = await prisma.user.create({
      data: {
        email: testUserBEmail,
        passwordHash: "$2a$12$e80/KkS...",
        displayName: "Live Test User B"
      }
    });
    userBId = userB.id;
    createdUserIds.add(userBId);
    tokenUserB = jwt.sign({}, JWT_SECRET, { subject: userBId, expiresIn: "1h" });
    assert.ok(userB.id);

    const scheduleA = await prisma.publishingSchedule.create({
      data: {
        userId: userAId,
        name: "Morning Post Schedule",
        cronExpression: "0 9 * * 1-5",
        timezone: "Asia/Kolkata",
        publishingMode: "REQUIRE_APPROVAL"
      }
    });
    scheduleAId = scheduleA.id;
    createdScheduleIds.add(scheduleAId);
    assert.ok(scheduleA.id);
    assert.equal(scheduleA.publishingMode, "REQUIRE_APPROVAL");
  });

  it("verifies direct PostgreSQL database-level ownership isolation", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    // User A queries their own schedules
    const schedulesA = await prisma.publishingSchedule.findMany({ where: { userId: userAId } });
    assert.equal(schedulesA.length, 1);
    assert.equal(schedulesA[0].id, scheduleAId);

    // User B queries their own schedules (must not see User A's schedule)
    const schedulesB = await prisma.publishingSchedule.findMany({ where: { userId: userBId } });
    assert.equal(schedulesB.length, 0);

    // Cross-user direct lookup
    const crossUserSchedule = await prisma.publishingSchedule.findFirst({
      where: { id: scheduleAId, userId: userBId }
    });
    assert.equal(crossUserSchedule, null);
  });

  /* ─── REAL EXPRESS + POSTGRESQL AUTHENTICATION & AUTHORIZATION TESTS ─── */

  it("1. Requests without authentication return HTTP 401", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const resGet = await request(app).get("/api/schedules");
    assert.equal(resGet.status, 401);
    assert.equal(resGet.body.error, "Authentication required");

    const resMe = await request(app).get("/api/auth/me");
    assert.equal(resMe.status, 401);
    assert.equal(resMe.body.error, "Authentication required");
  });

  it("2. Invalid Bearer tokens return HTTP 401", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const res = await request(app)
      .get("/api/schedules")
      .set("Authorization", "Bearer invalid-tampered-token-12345");

    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Invalid or expired access token");
  });

  it("3. Expired Bearer tokens return HTTP 401", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const expiredToken = jwt.sign({}, JWT_SECRET, { subject: userAId, expiresIn: "-10s" });
    const res = await request(app)
      .get("/api/schedules")
      .set("Authorization", `Bearer ${expiredToken}`);

    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Invalid or expired access token");
  });

  it("4. Valid HttpOnly cookie authentication works against real PostgreSQL data", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    // Authenticate using access_token cookie
    const resMe = await request(app)
      .get("/api/auth/me")
      .set("Cookie", [`access_token=${tokenUserA}`]);

    assert.equal(resMe.status, 200);
    assert.equal(resMe.body.user.id, userAId);
    assert.equal(resMe.body.user.email, testUserAEmail);

    const resSchedules = await request(app)
      .get("/api/schedules")
      .set("Cookie", [`access_token=${tokenUserA}`]);

    assert.equal(resSchedules.status, 200);
    assert.ok(Array.isArray(resSchedules.body.schedules));
    assert.equal(resSchedules.body.schedules.length, 1);
    assert.equal(resSchedules.body.schedules[0].id, scheduleAId);
  });

  it("5. Cookie-authenticated state-changing requests enforce the CSRF Origin policy", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    // A. Untrusted origin with valid auth cookie is rejected with HTTP 403
    const resUntrustedOrigin = await request(app)
      .post("/api/schedules")
      .set("Cookie", [`access_token=${tokenUserA}`])
      .set("Origin", "https://malicious-external-site.com")
      .send({
        name: "CSRF Exploit Schedule",
        cronExpression: "0 9 * * 1-5"
      });

    assert.equal(resUntrustedOrigin.status, 403);
    assert.equal(resUntrustedOrigin.body.error, "Invalid request origin");

    // B. Legitimate origin with valid auth cookie succeeds in real PostgreSQL
    const resTrustedOrigin = await request(app)
      .post("/api/schedules")
      .set("Cookie", [`access_token=${tokenUserA}`])
      .set("Origin", CLIENT_ORIGIN)
      .send({
        name: "Cookie Created Schedule",
        cronExpression: "0 10 * * 1-5",
        timezone: "Asia/Kolkata",
        publishingMode: "AUTO_PUBLISH"
      });

    assert.equal(resTrustedOrigin.status, 201);
    assert.equal(resTrustedOrigin.body.schedule.name, "Cookie Created Schedule");
    assert.equal(resTrustedOrigin.body.schedule.publishingMode, "AUTO_PUBLISH");
    createdScheduleIds.add(resTrustedOrigin.body.schedule.id);
  });

  it("6. A client cannot impersonate another user by supplying a userId in request data", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    // User B attempts to forge schedule creation attributed to User A by sending { userId: userAId } in payload
    const res = await request(app)
      .post("/api/schedules")
      .set("Authorization", `Bearer ${tokenUserB}`)
      .send({
        name: "Impersonation Attempt",
        cronExpression: "0 8 * * 1-5",
        userId: userAId // Attacker tries to inject victim's user ID
      });

    assert.equal(res.status, 201);
    // The created record MUST be owned by User B (from JWT), NOT the spoofed User A
    assert.equal(res.body.schedule.userId, userBId);
    assert.notEqual(res.body.schedule.userId, userAId);
    createdScheduleIds.add(res.body.schedule.id);

    // Verify in real PostgreSQL database
    const savedInDb = await prisma.publishingSchedule.findUnique({
      where: { id: res.body.schedule.id }
    });
    assert.equal(savedInDb?.userId, userBId);
  });

  it("7. User ownership restrictions remain effective for every schedule CRUD operation", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    // A. Read isolation: User B cannot retrieve User A's schedules via GET /api/schedules
    const resListB = await request(app)
      .get("/api/schedules")
      .set("Authorization", `Bearer ${tokenUserB}`);

    assert.equal(resListB.status, 200);
    const bScheduleIds = resListB.body.schedules.map((s: any) => s.id);
    assert.equal(bScheduleIds.includes(scheduleAId), false, "User B must not see User A's schedule");

    // B. Update isolation: User B cannot patch User A's schedule via PATCH /api/schedules/:id
    const resPatchB = await request(app)
      .patch(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserB}`)
      .send({ name: "Unauthorized Patch Attempt" });

    assert.equal(resPatchB.status, 404);
    assert.equal(resPatchB.body.error, "Schedule not found");

    // Verify record in PostgreSQL is unaltered
    const intactSchedule = await prisma.publishingSchedule.findUnique({ where: { id: scheduleAId } });
    assert.equal(intactSchedule?.name, "Morning Post Schedule");

    // C. Delete isolation: User B cannot delete User A's schedule via DELETE /api/schedules/:id
    const resDeleteB = await request(app)
      .delete(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserB}`);

    assert.equal(resDeleteB.status, 404);
    assert.equal(resDeleteB.body.error, "Schedule not found");

    // Verify record in PostgreSQL still exists
    const stillPresent = await prisma.publishingSchedule.findUnique({ where: { id: scheduleAId } });
    assert.ok(stillPresent);

    // D. Owner permissions: User A successfully updates and deletes their own schedule
    const resPatchA = await request(app)
      .patch(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserA}`)
      .send({ name: "Updated by Owner" });

    assert.equal(resPatchA.status, 200);
    assert.equal(resPatchA.body.schedule.name, "Updated by Owner");

    const resDeleteA = await request(app)
      .delete(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserA}`);

    assert.equal(resDeleteA.status, 204);

    // Verify record is deleted in PostgreSQL
    const deletedInDb = await prisma.publishingSchedule.findUnique({ where: { id: scheduleAId } });
    assert.equal(deletedInDb, null);
  });

  it("8. WebhookNonce enforces atomic uniqueness and persistent replay prevention in PostgreSQL", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const nonceService = new NonceService(prisma);
    const testNonce = `nonce_${testRunNonce}_${Math.random().toString(36).slice(2, 8)}`;
    const testSource = `${testEmailPrefix}_webhook`;

    // First attempt: valid insertion into PostgreSQL
    const firstAttempt = await nonceService.recordAndVerifyNonce(testNonce, testSource, 60000);
    assert.equal(firstAttempt.valid, true);

    // Verify record exists in PostgreSQL
    const inDb = await prisma.webhookNonce.findUnique({ where: { nonce: testNonce } });
    assert.ok(inDb);
    assert.equal(inDb.source, testSource);

    // Replay attempt: duplicate insertion of the exact same nonce MUST fail atomically
    const replayAttempt = await nonceService.recordAndVerifyNonce(testNonce, testSource, 60000);
    assert.equal(replayAttempt.valid, false);
    assert.ok(replayAttempt.reason?.includes("replay attempt detected"));

    // Cleanup the test nonce record
    await prisma.webhookNonce.delete({ where: { nonce: testNonce } }).catch(() => {});
  });
});

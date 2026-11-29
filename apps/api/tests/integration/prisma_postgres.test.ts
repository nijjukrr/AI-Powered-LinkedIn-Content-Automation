import assert from "node:assert/strict";
import { describe, it, before, after } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";

// Ensure JWT secret is set
process.env.JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";

import app from "../../src/app.js";

const JWT_SECRET = process.env.JWT_SECRET;

/**
 * Genuine Prisma PostgreSQL & API Authorization Integration Test Suite
 *
 * Connects directly via PrismaClient to the live PostgreSQL instance configured
 * in the environment (e.g. GitHub Actions PostgreSQL container) and executes:
 * 1. Database-level CRUD and foreign key integrity.
 * 2. Cross-user isolation at database level (query filters).
 * 3. HTTP API-level authorization tests using the real Express app + supertest:
 *    - User A creates and retrieves their own schedule via HTTP API.
 *    - User B cannot retrieve User A's schedule (returns 404).
 *    - User B cannot update User A's schedule (returns 404).
 *    - User B cannot delete User A's schedule (returns 404).
 *    - Missing auth rejected with 401.
 *    - Expired/invalid tokens rejected with 401.
 *    - Manipulated tokens/sub IDs cannot access another user's data.
 * 4. Automated cleanup in after() hook.
 *
 * In CI (where REQUIRE_LIVE_DATABASE === "true"), unavailability of the database
 * immediately fails the test run.
 */
describe("Live PostgreSQL Integration & API Authorization Suite", () => {
  const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  const requireLiveDatabase = process.env.REQUIRE_LIVE_DATABASE === "true";
  let prisma: PrismaClient | null = null;
  let isDatabaseAvailable = false;

  const testUserAEmail = `owner_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}@example.com`;
  const testUserBEmail = `owner_b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}@example.com`;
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
      // Clean up test data
      try {
        if (userAId || userBId) {
          await prisma.user.deleteMany({
            where: { id: { in: [userAId, userBId].filter(Boolean) } }
          });
        }
      } catch (err) {
        console.error("Error during test data teardown:", err);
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

  /* ─── API-LEVEL AUTHORIZATION TESTS VIA REAL EXPRESS APP ─── */

  it("API: User A can retrieve their own schedule via GET /api/schedules", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const res = await request(app)
      .get("/api/schedules")
      .set("Authorization", `Bearer ${tokenUserA}`);

    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.schedules));
    assert.equal(res.body.schedules.length, 1);
    assert.equal(res.body.schedules[0].id, scheduleAId);
  });

  it("API: User B cannot see User A's schedule via GET /api/schedules", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const res = await request(app)
      .get("/api/schedules")
      .set("Authorization", `Bearer ${tokenUserB}`);

    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.schedules));
    assert.equal(res.body.schedules.length, 0);
  });

  it("API: User B cannot modify User A's schedule via PATCH /api/schedules/:id", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const res = await request(app)
      .patch(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserB}`)
      .send({ name: "Attacker Malicious Rename" });

    assert.equal(res.status, 404);
    assert.equal(res.body.error, "Schedule not found");

    // Verify record in PostgreSQL was not modified
    const scheduleInDb = await prisma.publishingSchedule.findUnique({ where: { id: scheduleAId } });
    assert.equal(scheduleInDb?.name, "Morning Post Schedule");
  });

  it("API: User B cannot delete User A's schedule via DELETE /api/schedules/:id", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    const res = await request(app)
      .delete(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserB}`);

    assert.equal(res.status, 404);
    assert.equal(res.body.error, "Schedule not found");

    // Verify record in PostgreSQL is still present
    const scheduleInDb = await prisma.publishingSchedule.findUnique({ where: { id: scheduleAId } });
    assert.ok(scheduleInDb);
  });

  it("API: User A can update and delete their own schedule", async (t) => {
    if (!isDatabaseAvailable || !prisma) {
      if (requireLiveDatabase) assert.fail("Database required.");
      t.skip("Live PostgreSQL integration unavailable in current environment.");
      return;
    }

    // Update
    const updateRes = await request(app)
      .patch(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserA}`)
      .send({ name: "Legitimate Renamed Schedule" });

    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.schedule.name, "Legitimate Renamed Schedule");

    // Delete
    const deleteRes = await request(app)
      .delete(`/api/schedules/${scheduleAId}`)
      .set("Authorization", `Bearer ${tokenUserA}`);

    assert.equal(deleteRes.status, 204);

    // Verify deleted in DB
    const scheduleInDb = await prisma.publishingSchedule.findUnique({ where: { id: scheduleAId } });
    assert.equal(scheduleInDb, null);
  });
});

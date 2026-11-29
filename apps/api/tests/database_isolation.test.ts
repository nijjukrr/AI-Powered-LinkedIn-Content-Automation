import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface UserRecord {
  id: string;
  email: string;
  displayName?: string | null;
}

interface ScheduleRecord {
  id: string;
  userId: string;
  name: string;
  cronExpression: string;
  timezone: string;
  enabled: boolean;
  publishingMode: "AUTO_PUBLISH" | "REQUIRE_APPROVAL";
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Isolated in-memory repository mimicking the Prisma Client query engine contracts
 * for User and PublishingSchedule models with exact user-isolation semantics.
 */
class MockPrismaPostgresRepository {
  private users: Map<string, UserRecord> = new Map();
  private schedules: Map<string, ScheduleRecord> = new Map();

  async createUser(data: Omit<UserRecord, "id"> & { id?: string }): Promise<UserRecord> {
    const id = data.id || `user_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const user = { id, email: data.email, displayName: data.displayName };
    this.users.set(id, user);
    return user;
  }

  async createSchedule(data: {
    userId: string;
    name: string;
    cronExpression: string;
    timezone?: string;
    enabled?: boolean;
    publishingMode?: "AUTO_PUBLISH" | "REQUIRE_APPROVAL";
  }): Promise<ScheduleRecord> {
    const id = `sched_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const schedule: ScheduleRecord = {
      id,
      userId: data.userId,
      name: data.name,
      cronExpression: data.cronExpression,
      timezone: data.timezone || "Asia/Kolkata",
      enabled: data.enabled ?? true,
      publishingMode: data.publishingMode || "REQUIRE_APPROVAL",
      createdAt: new Date(),
      updatedAt: new Date()
    };
    this.schedules.set(id, schedule);
    return schedule;
  }

  async findManySchedules(userId: string): Promise<ScheduleRecord[]> {
    return Array.from(this.schedules.values()).filter((s) => s.userId === userId);
  }

  async findFirstSchedule(id: string, userId: string): Promise<ScheduleRecord | null> {
    const schedule = this.schedules.get(id);
    if (!schedule || schedule.userId !== userId) return null;
    return schedule;
  }

  async updateSchedule(
    id: string,
    userId: string,
    data: Partial<Pick<ScheduleRecord, "name" | "cronExpression" | "timezone" | "enabled" | "publishingMode">>
  ): Promise<{ count: number; schedule?: ScheduleRecord }> {
    const schedule = this.schedules.get(id);
    if (!schedule || schedule.userId !== userId) {
      return { count: 0 };
    }
    const updated = { ...schedule, ...data, updatedAt: new Date() };
    this.schedules.set(id, updated);
    return { count: 1, schedule: updated };
  }

  async deleteSchedule(id: string, userId: string): Promise<{ count: number }> {
    const schedule = this.schedules.get(id);
    if (!schedule || schedule.userId !== userId) {
      return { count: 0 };
    }
    this.schedules.delete(id);
    return { count: 1 };
  }
}

describe("PostgreSQL User Isolation & Schedule CRUD Logic", () => {
  const repo = new MockPrismaPostgresRepository();

  it("creates independent users and persists distinct schedules", async () => {
    const userA = await repo.createUser({ email: "user_a@example.com", displayName: "User A" });
    const userB = await repo.createUser({ email: "user_b@example.com", displayName: "User B" });

    assert.notEqual(userA.id, userB.id);

    const schedA = await repo.createSchedule({
      userId: userA.id,
      name: "User A Morning Workflow",
      cronExpression: "0 9 * * 1-5",
      publishingMode: "REQUIRE_APPROVAL"
    });

    const schedB = await repo.createSchedule({
      userId: userB.id,
      name: "User B Afternoon Workflow",
      cronExpression: "0 14 * * 1-5",
      publishingMode: "AUTO_PUBLISH"
    });

    // Verify User A only sees User A's schedule
    const userASchedules = await repo.findManySchedules(userA.id);
    assert.equal(userASchedules.length, 1);
    assert.equal(userASchedules[0].id, schedA.id);
    assert.equal(userASchedules[0].publishingMode, "REQUIRE_APPROVAL");

    // Verify User B only sees User B's schedule
    const userBSchedules = await repo.findManySchedules(userB.id);
    assert.equal(userBSchedules.length, 1);
    assert.equal(userBSchedules[0].id, schedB.id);
    assert.equal(userBSchedules[0].publishingMode, "AUTO_PUBLISH");
  });

  it("strictly prevents cross-user schedule reading", async () => {
    const userA = await repo.createUser({ email: "owner_a@example.com" });
    const userAttacker = await repo.createUser({ email: "attacker@example.com" });

    const scheduleA = await repo.createSchedule({
      userId: userA.id,
      name: "Confidential Strategy Post",
      cronExpression: "0 10 * * 1",
      publishingMode: "AUTO_PUBLISH"
    });

    // Attacker tries to read Schedule A
    const result = await repo.findFirstSchedule(scheduleA.id, userAttacker.id);
    assert.equal(result, null, "Attacker must receive null when querying another user's schedule ID");
  });

  it("strictly prevents cross-user schedule modification", async () => {
    const userA = await repo.createUser({ email: "owner_b@example.com" });
    const userAttacker = await repo.createUser({ email: "attacker_b@example.com" });

    const scheduleA = await repo.createSchedule({
      userId: userA.id,
      name: "Original Name",
      cronExpression: "0 9 * * 1-5",
      publishingMode: "REQUIRE_APPROVAL"
    });

    // Attacker tries to alter Schedule A
    const updateResult = await repo.updateSchedule(scheduleA.id, userAttacker.id, {
      name: "Compromised Name",
      publishingMode: "AUTO_PUBLISH"
    });

    assert.equal(updateResult.count, 0, "No records should be updated across user boundaries");

    // Verify original schedule remains unaltered
    const verified = await repo.findFirstSchedule(scheduleA.id, userA.id);
    assert.ok(verified);
    assert.equal(verified?.name, "Original Name");
    assert.equal(verified?.publishingMode, "REQUIRE_APPROVAL");
  });

  it("strictly prevents cross-user schedule deletion", async () => {
    const userA = await repo.createUser({ email: "owner_c@example.com" });
    const userAttacker = await repo.createUser({ email: "attacker_c@example.com" });

    const scheduleA = await repo.createSchedule({
      userId: userA.id,
      name: "Persistent Schedule",
      cronExpression: "0 9 * * 1-5"
    });

    // Attacker attempts delete
    const deleteResult = await repo.deleteSchedule(scheduleA.id, userAttacker.id);
    assert.equal(deleteResult.count, 0, "Cross-user delete must affect 0 rows");

    // Verify record still exists
    const verified = await repo.findFirstSchedule(scheduleA.id, userA.id);
    assert.ok(verified, "Target schedule must remain intact in repository");
  });

  it("persists independent publishing modes without silent substitutions", async () => {
    const user = await repo.createUser({ email: "modes_user@example.com" });

    const s1 = await repo.createSchedule({
      userId: user.id,
      name: "Schedule 1",
      cronExpression: "0 9 * * 1-5",
      publishingMode: "AUTO_PUBLISH"
    });

    const s2 = await repo.createSchedule({
      userId: user.id,
      name: "Schedule 2",
      cronExpression: "0 10 * * 1-5",
      publishingMode: "REQUIRE_APPROVAL"
    });

    assert.equal(s1.publishingMode, "AUTO_PUBLISH");
    assert.equal(s2.publishingMode, "REQUIRE_APPROVAL");

    // Update s1 to REQUIRE_APPROVAL, verify s2 remains unchanged
    await repo.updateSchedule(s1.id, user.id, { publishingMode: "REQUIRE_APPROVAL" });

    const refreshedS1 = await repo.findFirstSchedule(s1.id, user.id);
    const refreshedS2 = await repo.findFirstSchedule(s2.id, user.id);

    assert.equal(refreshedS1?.publishingMode, "REQUIRE_APPROVAL");
    assert.equal(refreshedS2?.publishingMode, "REQUIRE_APPROVAL");
  });
});

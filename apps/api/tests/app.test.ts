import assert from "node:assert/strict";
import { describe, it } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";

// Ensure JWT_SECRET is configured before loading app
process.env.JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";

import app, { isValidCronExpression, isValidTimezone } from "../src/app.js";

const JWT_SECRET = process.env.JWT_SECRET;

describe("LinkedIn Studio API & Security Hardening", () => {
  it("returns a healthy service status", async () => {
    const response = await request(app).get("/api/health");
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "ok");
    assert.equal(response.body.service, "linkedin-studio-api");
  });

  describe("Authentication & Session Security", () => {
    it("rejects schedule access without a token or cookie", async () => {
      const response = await request(app).get("/api/schedules");
      assert.equal(response.status, 401);
      assert.equal(response.body.error, "Authentication required");
    });

    it("authenticates using HttpOnly cookie access_token", async () => {
      const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-id", expiresIn: "1h" });
      const response = await request(app)
        .post("/api/schedules")
        .set("Cookie", [`access_token=${validToken}`])
        .set("Origin", "http://localhost:5173")
        .send({ name: "x" }); // Invalid name length (< 2)

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid schedule");
    });

    it("rejects expired or malformed JWT access tokens", async () => {
      const expiredToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-id", expiresIn: "-1s" });
      const response = await request(app)
        .get("/api/schedules")
        .set("Cookie", [`access_token=${expiredToken}`]);

      assert.equal(response.status, 401);
      assert.equal(response.body.error, "Invalid or expired access token");
    });

    it("handles logout by clearing the auth cookie", async () => {
      const response = await request(app)
        .post("/api/auth/logout")
        .set("Origin", "http://localhost:5173");

      assert.equal(response.status, 200);
      assert.equal(response.body.message, "Successfully logged out");
      const setCookie = response.headers["set-cookie"];
      assert.ok(setCookie);
      const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
      assert.ok(cookies.some((c: string) => c.includes("access_token=;") || c.includes("Max-Age=0")));
    });

    it("validates registration before accessing the database", async () => {
      const response = await request(app)
        .post("/api/auth/register")
        .set("Origin", "http://localhost:5173")
        .send({
          email: "not-an-email",
          password: "short"
        });
      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid registration details");
    });

    it("validates login payload requirements", async () => {
      const response = await request(app)
        .post("/api/auth/login")
        .set("Origin", "http://localhost:5173")
        .send({
          email: "invalid-email"
        });
      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid login details");
    });
  });

  describe("CSRF Protection Policy", () => {
    it("allows state-changing requests with matching origin", async () => {
      const response = await request(app)
        .post("/api/auth/register")
        .set("Origin", "http://localhost:5173")
        .send({ email: "invalid", password: "short" });

      assert.equal(response.status, 400); // Passes CSRF, fails schema validation
    });

    it("rejects state-changing requests from untrusted origins", async () => {
      const response = await request(app)
        .post("/api/auth/register")
        .set("Origin", "https://malicious-site.com")
        .send({ email: "attacker@test.com", password: "password123456" });

      assert.equal(response.status, 403);
      assert.equal(response.body.error, "Invalid request origin");
    });

    it("allows Bearer token clients to bypass browser cookie Origin validation", async () => {
      const validToken = jwt.sign({}, JWT_SECRET, { subject: "api-client-user", expiresIn: "1h" });
      const response = await request(app)
        .post("/api/schedules")
        .set("Authorization", `Bearer ${validToken}`)
        // No Origin header sent (typical CLI/curl/mobile client)
        .send({ name: "x" }); // Invalid name length (< 2)

      // Does NOT return 403 CSRF error; proceeds directly to route validator returning 400
      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid schedule");
    });
  });

  describe("Cron Parser & Timezone Validation", () => {
    it("validates 5-field cron expressions correctly with cron-parser", () => {
      assert.equal(isValidCronExpression("0 9 * * 1-5"), true);
      assert.equal(isValidCronExpression("*/15 * * * *"), true);
      assert.equal(isValidCronExpression("0 0 1 1 *"), true);
      assert.equal(isValidCronExpression("10-30/5 * * * *"), true);
      assert.equal(isValidCronExpression("invalid"), false);
      assert.equal(isValidCronExpression("0 9 * *"), false); // 4 fields
      assert.equal(isValidCronExpression("0 25 * * *"), false); // Invalid hour 25
      assert.equal(isValidCronExpression("60 * * * *"), false); // Invalid minute 60
      assert.equal(isValidCronExpression("0 9 * 13 *"), false); // Invalid month 13
    });

    it("validates IANA timezones correctly", () => {
      assert.equal(isValidTimezone("Asia/Kolkata"), true);
      assert.equal(isValidTimezone("America/New_York"), true);
      assert.equal(isValidTimezone("Europe/London"), true);
      assert.equal(isValidTimezone("UTC"), true);
      assert.equal(isValidTimezone("Invalid/Zone"), false);
      assert.equal(isValidTimezone("NotATimezone"), false);
    });

    it("rejects invalid cron expressions on schedule creation", async () => {
      const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-123", expiresIn: "1h" });
      const response = await request(app)
        .post("/api/schedules")
        .set("Authorization", `Bearer ${validToken}`)
        .send({
          name: "Malformed Cron Schedule",
          timezone: "Asia/Kolkata",
          cronExpression: "invalid-cron",
          publishingMode: "REQUIRE_APPROVAL"
        });

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid schedule");
    });

    it("rejects invalid timezone on schedule creation", async () => {
      const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-123", expiresIn: "1h" });
      const response = await request(app)
        .post("/api/schedules")
        .set("Authorization", `Bearer ${validToken}`)
        .send({
          name: "Invalid Timezone Schedule",
          timezone: "Mars/Olympus_Mons",
          cronExpression: "0 9 * * 1-5",
          publishingMode: "REQUIRE_APPROVAL"
        });

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid schedule");
    });

    it("validates schedule publishingMode enum schema", async () => {
      const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-123", expiresIn: "1h" });
      const response = await request(app)
        .post("/api/schedules")
        .set("Authorization", `Bearer ${validToken}`)
        .send({
          name: "Test Schedule",
          cronExpression: "0 9 * * 1-5",
          timezone: "UTC",
          publishingMode: "INVALID_MODE"
        });

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid schedule");
    });
  });

  describe("API Fallback & Error Handling", () => {
    it("returns JSON for unknown API routes", async () => {
      const response = await request(app).get("/api/does-not-exist");
      assert.equal(response.status, 404);
      assert.equal(response.body.error, "Not found");
    });

    it("rejects trigger when n8n webhook is unconfigured", async () => {
      const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-123", expiresIn: "1h" });
      const response = await request(app)
        .post("/api/schedules/nonexistent-id/trigger")
        .set("Authorization", `Bearer ${validToken}`);

      // Webhook URL or secret is not set in test environment, correctly responds 503
      assert.equal(response.status, 503);
      assert.equal(response.body.error, "n8n webhook is not configured or secret is invalid");
    });

    it("enforces OWNER_APPROVAL_PASSWORD on register and login when configured", async () => {
      process.env.OWNER_APPROVAL_PASSWORD = "test-owner-approval-secret";
      try {
        const regRes = await request(app)
          .post("/api/auth/register")
          .send({ email: "owner-gate@example.com", password: "ValidPassword123!" });
        assert.equal(regRes.status, 403);
        assert.equal(regRes.body.code, "OWNER_APPROVAL_REQUIRED");

        const loginRes = await request(app)
          .post("/api/auth/login")
          .send({
            email: "owner-gate@example.com",
            password: "ValidPassword123!",
            ownerApprovalPassword: "wrong-approval-password"
          });
        assert.equal(loginRes.status, 403);
        assert.equal(loginRes.body.code, "OWNER_APPROVAL_REQUIRED");
      } finally {
        delete process.env.OWNER_APPROVAL_PASSWORD;
      }
    });
  });
});

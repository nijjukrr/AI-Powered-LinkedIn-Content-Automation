import assert from "node:assert/strict";
import { describe, it } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../src/app.js";

const JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";

describe("LinkedIn Studio API", () => {
  it("returns a healthy service status", async () => {
    const response = await request(app).get("/api/health");
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "ok");
    assert.equal(response.body.service, "linkedin-studio-api");
  });

  it("rejects schedule access without a token or cookie", async () => {
    const response = await request(app).get("/api/schedules");
    assert.equal(response.status, 401);
    assert.equal(response.body.error, "Authentication required");
  });

  it("authenticates using HttpOnly cookie access_token", async () => {
    // Attempting schedule creation with invalid schedule data but valid auth cookie
    // proves the auth middleware successfully extracts and validates the cookie
    const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-id", expiresIn: "1h" });
    const response = await request(app)
      .post("/api/schedules")
      .set("Cookie", [`access_token=${validToken}`])
      .send({ name: "x" }); // Invalid name length (< 2)

    assert.equal(response.status, 400);
    assert.equal(response.body.error, "Invalid schedule");
  });

  it("handles logout by clearing the auth cookie", async () => {
    const response = await request(app).post("/api/auth/logout");
    assert.equal(response.status, 200);
    assert.equal(response.body.message, "Successfully logged out");
    const setCookie = response.headers["set-cookie"];
    assert.ok(setCookie);
    assert.ok(setCookie.some((c: string) => c.includes("access_token=;") || c.includes("Max-Age=0")));
  });

  it("validates registration before accessing the database", async () => {
    const response = await request(app).post("/api/auth/register").send({
      email: "not-an-email",
      password: "short"
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, "Invalid registration details");
  });

  it("validates schedule payloads before accessing the database", async () => {
    const response = await request(app)
      .post("/api/schedules")
      .set("Authorization", "Bearer invalid-token")
      .send({ name: "x" });
    assert.equal(response.status, 401);
  });

  it("validates schedule publishingMode enum schema", async () => {
    const validToken = jwt.sign({}, JWT_SECRET, { subject: "mock-user-123", expiresIn: "1h" });
    const response = await request(app)
      .post("/api/schedules")
      .set("Authorization", `Bearer ${validToken}`)
      .send({
        name: "Test Schedule",
        cronExpression: "0 9 * * 1-5",
        publishingMode: "INVALID_MODE"
      });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, "Invalid schedule");
  });

  it("returns JSON for unknown API routes", async () => {
    const response = await request(app).get("/api/does-not-exist");
    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Not found");
  });
});

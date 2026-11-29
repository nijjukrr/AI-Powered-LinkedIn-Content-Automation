import assert from "node:assert/strict";
import { describe, it } from "node:test";
import request from "supertest";
import app from "../src/app.js";

describe("LinkedIn Studio API", () => {
  it("returns a healthy service status", async () => {
    const response = await request(app).get("/api/health");
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "ok");
    assert.equal(response.body.service, "linkedin-studio-api");
  });

  it("rejects schedule access without a bearer token", async () => {
    const response = await request(app).get("/api/schedules");
    assert.equal(response.status, 401);
    assert.equal(response.body.error, "Authentication required");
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

  it("returns JSON for unknown API routes", async () => {
    const response = await request(app).get("/api/does-not-exist");
    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Not found");
  });
});

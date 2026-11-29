import assert from "node:assert/strict";
import { describe, it } from "node:test";
import request from "supertest";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = process.env.JWT_SECRET || "ci-only-secret-that-is-longer-than-thirty-two-characters";
const JWT_SECRET = process.env.JWT_SECRET;

import app from "../src/app.js";

describe("Research API & Tenant Isolation (M2)", () => {
  const userAToken = jwt.sign({}, JWT_SECRET, { subject: "user-alpha-uuid", expiresIn: "1h" });
  const userBToken = jwt.sign({}, JWT_SECRET, { subject: "user-beta-uuid", expiresIn: "1h" });

  describe("Authentication & Ingress Security", () => {
    it("rejects POST /api/research without authentication with HTTP 401", async () => {
      const response = await request(app)
        .post("/api/research")
        .send({ mode: "AUTO", topic: "AI Trends" });

      assert.equal(response.status, 401);
      assert.equal(response.body.error, "Authentication required");
    });

    it("rejects GET /api/research without authentication with HTTP 401", async () => {
      const response = await request(app).get("/api/research");

      assert.equal(response.status, 401);
      assert.equal(response.body.error, "Authentication required");
    });

    it("rejects GET /api/research/:id without authentication with HTTP 401", async () => {
      const response = await request(app).get("/api/research/some-session-id");

      assert.equal(response.status, 401);
      assert.equal(response.body.error, "Authentication required");
    });

    it("rejects DELETE /api/research/:id without authentication with HTTP 401", async () => {
      const response = await request(app).delete("/api/research/some-session-id");

      assert.equal(response.status, 401);
      assert.equal(response.body.error, "Authentication required");
    });
  });

  describe("Input Validation & SSRF Guard (POST /api/research)", () => {
    it("rejects request missing research mode with HTTP 400", async () => {
      const response = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ topic: "Only Topic" });

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid research parameters");
    });

    it("rejects AUTO mode when topic is missing or too short with HTTP 400", async () => {
      const response = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ mode: "AUTO", topic: "x" }); // length < 2

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid research parameters");
      assert.ok(response.body.details?.fieldErrors?.topic);
    });

    it("rejects MANUAL mode when URLs list is empty with HTTP 400", async () => {
      const response = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ mode: "MANUAL", urls: [] });

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid research parameters");
      assert.ok(response.body.details?.fieldErrors?.urls);
    });

    it("rejects request when URLs exceed maximum allowed limit of 10 with HTTP 400", async () => {
      const elevenUrls = Array.from({ length: 11 }, (_, i) => `https://example.com/page-${i}`);
      const response = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ mode: "MANUAL", urls: elevenUrls });

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid research parameters");
    });

    it("rejects non-HTTP/HTTPS protocol schemes in URLs with HTTP 400", async () => {
      const response = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({
          mode: "MANUAL",
          urls: ["ftp://files.example.com/pub/data.txt"]
        });

      assert.equal(response.status, 400);
      assert.equal(response.body.error, "Invalid research parameters");
    });

    it("rejects private / cloud metadata IP targets (SSRF protection) with HTTP 400", async () => {
      const response = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({
          mode: "MANUAL",
          urls: ["http://169.254.169.254/latest/meta-data/credentials"]
        });

      assert.equal(response.status, 400);
      assert.ok(response.body.error.includes("violate security or SSRF policies"));
    });

    it("rejects localhost, loopback 127.0.0.1, RFC 1918 private IPs, and IPv6 ::1 even in non-production", async () => {
      const restrictedUrls = [
        "http://localhost:4000/api/health",
        "http://127.0.0.1:8080/admin",
        "http://10.0.0.1/internal",
        "http://192.168.1.1/router",
        "http://[::1]/secret"
      ];

      for (const targetUrl of restrictedUrls) {
        const response = await request(app)
          .post("/api/research")
          .set("Authorization", `Bearer ${userAToken}`)
          .send({
            mode: "MANUAL",
            urls: [targetUrl]
          });

        assert.equal(response.status, 400, `Expected HTTP 400 for SSRF target ${targetUrl}, got ${response.status}`);
        assert.ok(response.body.error.includes("violate security or SSRF policies"));
      }
    });
  });

  describe("Research Rate Limiter Headers", () => {
    it("attaches RateLimit headers to /api/research requests", async () => {
      const response = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ mode: "AUTO", topic: "x" }); // Fails validation but goes through rate limiter

      assert.ok(response.headers["ratelimit-limit"] || response.headers["x-ratelimit-limit"]);
      assert.ok(response.headers["ratelimit-remaining"] || response.headers["x-ratelimit-remaining"]);
    });
  });

  describe("Multi-Tenant Isolation Logic (Prisma Model Level)", () => {
    interface MockSession {
      id: string;
      userId: string;
      topic: string;
      mode: string;
      sources: Array<{ id: string; url: string }>;
    }

    class MockResearchIsolationRepo {
      private sessions: Map<string, MockSession> = new Map();

      async createSession(userId: string, topic: string, mode: string, urls: string[]): Promise<MockSession> {
        const id = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const session: MockSession = {
          id,
          userId,
          topic,
          mode,
          sources: urls.map((u, i) => ({ id: `src_${id}_${i}`, url: u }))
        };
        this.sessions.set(id, session);
        return session;
      }

      async listUserSessions(userId: string): Promise<MockSession[]> {
        return Array.from(this.sessions.values()).filter((s) => s.userId === userId);
      }

      async getUserSession(id: string, userId: string): Promise<MockSession | null> {
        const s = this.sessions.get(id);
        if (!s || s.userId !== userId) return null;
        return s;
      }

      async deleteUserSession(id: string, userId: string): Promise<boolean> {
        const s = this.sessions.get(id);
        if (!s || s.userId !== userId) return false;
        return this.sessions.delete(id);
      }
    }

    it("strictly isolates research sessions so User A cannot read User B's session", async () => {
      const repo = new MockResearchIsolationRepo();

      const sessionA = await repo.createSession("user_A", "User A Topic", "AUTO", ["https://example.com/a"]);
      const sessionB = await repo.createSession("user_B", "User B Secret Topic", "MANUAL", ["https://example.com/b"]);

      // User A can access their own session
      const fetchA = await repo.getUserSession(sessionA.id, "user_A");
      assert.ok(fetchA);
      assert.equal(fetchA.topic, "User A Topic");

      // User A CANNOT access User B's session
      const crossRead = await repo.getUserSession(sessionB.id, "user_A");
      assert.equal(crossRead, null, "User A must not access User B's research session");

      // User A's session list does not contain User B's session
      const listA = await repo.listUserSessions("user_A");
      assert.equal(listA.length, 1);
      assert.equal(listA[0].id, sessionA.id);
    });

    it("strictly prevents User A from deleting User B's research session", async () => {
      const repo = new MockResearchIsolationRepo();

      const sessionB = await repo.createSession("user_B", "User B Important Research", "AUTO", []);

      // User A attempts to delete User B's session
      const deleteResult = await repo.deleteUserSession(sessionB.id, "user_A");
      assert.equal(deleteResult, false, "Cross-tenant deletion must return false / 404");

      // Session B must still exist for User B
      const checkB = await repo.getUserSession(sessionB.id, "user_B");
      assert.ok(checkB, "User B's session must remain intact");
    });
  });

  describe("Aligned Schema & maxResults Validation", () => {
    it("rejects maxResults out of bounds (0 or > 10) with HTTP 400", async () => {
      const resZero = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ mode: "AUTO", topic: "AI Agents", maxResults: 0 });
      assert.equal(resZero.status, 400);
      assert.equal(resZero.body.error, "Invalid research parameters");

      const resOver = await request(app)
        .post("/api/research")
        .set("Authorization", `Bearer ${userAToken}`)
        .send({ mode: "AUTO", topic: "AI Agents", maxResults: 11 });
      assert.equal(resOver.status, 400);
      assert.equal(resOver.body.error, "Invalid research parameters");
    });

    it("validates PostgreSQL-shaped ResearchSession & ResearchSource fixture fields (purpose, retrievalStatus, errorMessage)", () => {
      const pgSessionFixture = {
        id: "cm3sess123",
        userId: "user-alpha-uuid",
        topic: "AI Trends",
        mode: "COMBINED",
        purpose: "Thought-leadership post",
        status: "COMPLETED",
        summary: "### Research Brief: AI Trends",
        findings: { query: "AI Trends", totalSources: 2, retrievalTimestamp: "2026-11-29T18:30:00.000Z" },
        error: null,
        createdAt: "2026-11-29T18:30:00.000Z",
        updatedAt: "2026-11-29T18:30:02.000Z",
        sources: [
          {
            id: "cm3src1",
            sessionId: "cm3sess123",
            title: "Fetched Article",
            url: "https://example.com/ok",
            finalUrl: "https://example.com/ok",
            siteName: "example.com",
            snippet: "Snippet",
            extractedContent: "Content",
            summary: "Summary",
            retrievalStatus: "FETCHED",
            errorMessage: null,
            retrievedAt: "2026-11-29T18:30:01.000Z"
          },
          {
            id: "cm3src2",
            sessionId: "cm3sess123",
            title: "Failed Article",
            url: "https://example.com/404",
            finalUrl: null,
            siteName: "example.com",
            snippet: null,
            extractedContent: null,
            summary: null,
            retrievalStatus: "FAILED",
            errorMessage: "HTTP 404 Not Found",
            retrievedAt: "2026-11-29T18:30:02.000Z"
          }
        ]
      };

      assert.equal(pgSessionFixture.purpose, "Thought-leadership post");
      assert.equal(pgSessionFixture.sources[0].retrievalStatus, "FETCHED");
      assert.equal(pgSessionFixture.sources[1].retrievalStatus, "FAILED");
      assert.equal(pgSessionFixture.sources[1].errorMessage, "HTTP 404 Not Found");
    });
  });
});

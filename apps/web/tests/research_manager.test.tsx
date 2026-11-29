import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResearchManager, normalizeRetrievalStatus } from "../src/components/ResearchManager";
import type { ResearchSession } from "../src/types/api";

describe("ResearchManager Frontend Regression Tests (M2)", () => {
  describe("normalizeRetrievalStatus", () => {
    it("normalizes FETCHED, FAILED, and FILTERED_SSRF statuses", () => {
      assert.deepEqual(normalizeRetrievalStatus("FETCHED"), { label: "FETCHED", className: "fetched" });
      assert.deepEqual(normalizeRetrievalStatus("FAILED"), { label: "FAILED", className: "failed" });
      assert.deepEqual(normalizeRetrievalStatus("FILTERED_SSRF"), { label: "FILTERED_SSRF", className: "filtered_ssrf" });
    });

    it("handles missing, null, or undefined retrievalStatus without throwing", () => {
      assert.deepEqual(normalizeRetrievalStatus(undefined), { label: "UNKNOWN", className: "unknown" });
      assert.deepEqual(normalizeRetrievalStatus(null), { label: "UNKNOWN", className: "unknown" });
      assert.deepEqual(normalizeRetrievalStatus(""), { label: "UNKNOWN", className: "unknown" });
    });
  });

  describe("PostgreSQL-shaped API Response Rendering", () => {
    it("renders PostgreSQL-shaped ResearchSession with FETCHED, FAILED, FILTERED_SSRF, and missing retrievalStatus without crashing", () => {
      const pgShapedSession: ResearchSession = {
        id: "cm3research001",
        userId: "cm3user001",
        topic: "PostgreSQL 16 Multi-Tenancy",
        mode: "COMBINED",
        purpose: "LinkedIn technical deep-dive",
        status: "COMPLETED",
        summary: "### Research Brief: PostgreSQL 16 Multi-Tenancy\n\nReviewed 4 sources.",
        findings: {
          query: "PostgreSQL 16 Multi-Tenancy",
          totalSources: 4,
          retrievalTimestamp: "2026-11-29T18:30:00.000Z"
        },
        error: null,
        createdAt: "2026-11-29T18:30:00.000Z",
        updatedAt: "2026-11-29T18:30:05.000Z",
        sources: [
          {
            id: "src_1",
            sessionId: "cm3research001",
            title: "Postgres RLS Guide",
            url: "https://example.com/rls",
            finalUrl: "https://example.com/rls",
            siteName: "example.com",
            snippet: "Row-level security isolation details",
            extractedContent: "# Row-level security\nPostgreSQL RLS enforces tenant isolation.",
            summary: "PostgreSQL RLS enforces tenant isolation.",
            retrievalStatus: "FETCHED",
            errorMessage: null,
            retrievedAt: "2026-11-29T18:30:01.000Z"
          },
          {
            id: "src_2",
            sessionId: "cm3research001",
            title: "Broken External Page",
            url: "https://broken.example.com/404",
            finalUrl: null,
            siteName: "broken.example.com",
            snippet: null,
            extractedContent: null,
            summary: null,
            retrievalStatus: "FAILED",
            errorMessage: "HTTP 404 Not Found",
            retrievedAt: "2026-11-29T18:30:02.000Z"
          },
          {
            id: "src_3",
            sessionId: "cm3research001",
            title: "Blocked Internal Target",
            url: "http://169.254.169.254/latest/meta-data",
            finalUrl: null,
            siteName: null,
            snippet: null,
            extractedContent: null,
            summary: null,
            retrievalStatus: "FILTERED_SSRF",
            errorMessage: "Blocked by SSRF filter: Private or prohibited network target",
            retrievedAt: "2026-11-29T18:30:03.000Z"
          },
          {
            id: "src_4_legacy",
            sessionId: "cm3research001",
            title: "Legacy Source Without Status",
            url: "https://legacy.example.com/post",
            finalUrl: null,
            siteName: "legacy.example.com",
            snippet: "Legacy snippet",
            extractedContent: "Legacy content",
            summary: "Legacy summary",
            // Simulate legacy/partial PostgreSQL row missing retrievalStatus
            retrievalStatus: undefined as unknown as string,
            errorMessage: null,
            retrievedAt: "2026-11-29T18:30:04.000Z"
          }
        ]
      };

      const html = renderToStaticMarkup(
        React.createElement(ResearchManager, {
          initialActiveSession: pgShapedSession,
          initialSessions: [pgShapedSession]
        })
      );

      assert.ok(html.includes("PostgreSQL 16 Multi-Tenancy"));
      assert.ok(html.includes("LinkedIn technical deep-dive"));
      assert.ok(html.includes("Postgres RLS Guide"));
      assert.ok(html.includes("retrieval-status fetched"));
      assert.ok(html.includes("retrieval-status failed"));
      assert.ok(html.includes("retrieval-status filtered_ssrf"));
      assert.ok(html.includes("retrieval-status unknown"));
      assert.ok(html.includes("Legacy Source Without Status"));
    });
  });
});

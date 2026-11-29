import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResearchManager, normalizeRetrievalStatus } from "../src/components/ResearchManager";
import { AuthContext } from "../src/context/AuthContext";
import { Dashboard } from "../src/App";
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

  describe("Responsive Layout, Mobile Drawer & Sidebar Overflow Regression", () => {
    it("renders mobile drawer trigger, close button, aria-expanded, and email title inside Dashboard", () => {
      const longEmail = "m2.extremely.long.workspace.user.email@enterprise-domain.example.com";
      const html = renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: { id: "u1", email: longEmail, displayName: "M2 Responsive Tester" },
              loading: false,
              error: null,
              login: async () => {},
              register: async () => {},
              logout: async () => {},
              clearError: () => {}
            }
          },
          React.createElement(Dashboard)
        )
      );

      assert.ok(html.includes("mobile-menu"), "Topbar must include mobile-menu hamburger button");
      assert.ok(html.includes("mobile-close"), "Sidebar must include mobile-close drawer button");
      assert.ok(html.includes('aria-expanded="false"'), "Hamburger button must expose aria-expanded");
      assert.ok(html.includes(`title="${longEmail}"`), "Sidebar workspace email must include tooltip title");
    });

    it("enforces responsive mobile stacking after desktop grid rule, drawer CSS, and workspace email ellipsis truncation", () => {
      const cssPath = path.resolve(import.meta.dirname, "../src/styles.css");
      const rawCss = fs.readFileSync(cssPath, "utf-8");
      const css = rawCss.replace(/\s*([{:;}(),])\s*/g, "$1").replace(/\s+/g, " ");

      const desktopGridIdx = css.indexOf(".research-modes-grid{display:grid;grid-template-columns:repeat(3,1fr)");
      const mobileGridIdx = css.lastIndexOf(".research-modes-grid");
      assert.ok(desktopGridIdx !== -1 && mobileGridIdx > desktopGridIdx, "Mobile stacking media rule must follow desktop 3-col rule in CSS cascade");
      assert.ok(css.includes(".sidebar.open{transform:translateX(0)}"), "Mobile drawer open class must slide sidebar into view");
      assert.ok(css.includes(".sidebar-backdrop{display:block"), "Mobile drawer must render backdrop overlay");
      assert.ok(css.includes("text-overflow:ellipsis"), "Workspace email must truncate cleanly with ellipsis");
      assert.ok(css.includes("min-width:0"), "Workspace flex child must allow shrinking without crowding chevron");
    });
  });
});

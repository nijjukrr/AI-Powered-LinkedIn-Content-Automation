import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiStudioManager } from "../src/components/AiStudioManager";
import type { GenerationJob } from "../src/types/api";

describe("AiStudioManager Frontend & Workflow Regression Tests (M3)", () => {
  it("renders completed GenerationJob with 1 editable post, 2 image variations, and zero publishing buttons", () => {
    const completedJob: GenerationJob = {
      id: "job_m3_1",
      userId: "user_1",
      researchSessionId: "res_1",
      idempotencyKey: "idem_1",
      correlationId: "corr_1",
      executionMode: "BYOK",
      status: "COMPLETED",
      topic: "Structured AI Workflows",
      audience: "Engineers",
      tone: "practical",
      retryCount: 0,
      maxRetries: 2,
      createdAt: "2026-11-29T18:00:00.000Z",
      updatedAt: "2026-11-29T18:00:05.000Z",
      post: {
        id: "post_1",
        jobId: "job_m3_1",
        userId: "user_1",
        title: "Structured AI Workflows",
        body: "Always isolate untrusted web content before passing to an LLM.",
        hashtags: ["#AI", "#Engineering"],
        selectedImageId: "img_1",
        isEdited: false,
        createdAt: "2026-11-29T18:00:02.000Z",
        updatedAt: "2026-11-29T18:00:02.000Z"
      },
      images: [
        {
          id: "img_1",
          jobId: "job_m3_1",
          userId: "user_1",
          variationIndex: 1,
          storageKey: "generations/user_1/job_m3_1/variation-1.png",
          mimeType: "image/png",
          status: "READY",
          previewUrl: "/api/images/img_1",
          promptUsed: "Editorial diagram"
        },
        {
          id: "img_2",
          jobId: "job_m3_1",
          userId: "user_1",
          variationIndex: 2,
          storageKey: "generations/user_1/job_m3_1/variation-2.png",
          mimeType: "image/png",
          status: "READY",
          previewUrl: "/api/images/img_2",
          promptUsed: "Isometric architecture"
        }
      ]
    };

    const html = renderToStaticMarkup(
      React.createElement(AiStudioManager, {
        initialActiveJob: completedJob,
        initialJobs: [completedJob],
        initialEntitlement: { id: "ent_1", userId: "user_1", status: "AVAILABLE" },
        initialProviders: [
          {
            id: "p1",
            provider: "OPENAI",
            keyPreview: "sk-p...1234",
            keyVersion: "v1",
            isActive: true,
            createdAt: "2026-11-29T18:00:00.000Z",
            updatedAt: "2026-11-29T18:00:00.000Z"
          }
        ],
        initialResearchSessions: [
          {
            id: "res_1",
            userId: "user_1",
            topic: "PostgreSQL Indexing",
            mode: "AUTO",
            status: "COMPLETED",
            summary: "Summary",
            createdAt: "2026-11-29T17:00:00.000Z",
            updatedAt: "2026-11-29T17:00:00.000Z",
            _count: { sources: 3 }
          }
        ]
      })
    );

    assert.ok(html.includes("Structured AI Workflows"));
    assert.ok(html.includes("Variation #1"));
    assert.ok(html.includes("Variation #2"));
    assert.ok(html.includes("Preferred Image Selected"));
    assert.ok(html.includes("Save Draft"));
    assert.ok(html.includes("PostgreSQL Indexing"));
    assert.ok(!/Publish to LinkedIn/i.test(html), "M3 must not render LinkedIn publishing controls");
  });

  it("renders PARTIAL_FAILED job with Retry and Abandon & Refund controls", () => {
    const partialJob: GenerationJob = {
      id: "job_partial",
      userId: "user_1",
      idempotencyKey: "idem_p",
      correlationId: "corr_p",
      executionMode: "PLATFORM_FREE",
      status: "PARTIAL_FAILED",
      topic: "Partial Failure Test",
      retryCount: 0,
      maxRetries: 2,
      createdAt: "2026-11-29T18:00:00.000Z",
      updatedAt: "2026-11-29T18:00:05.000Z",
      post: {
        id: "post_p",
        jobId: "job_partial",
        userId: "user_1",
        title: "Partial Post",
        body: "Post body survived image failure.",
        hashtags: ["#AI"],
        isEdited: false,
        createdAt: "2026-11-29T18:00:02.000Z",
        updatedAt: "2026-11-29T18:00:02.000Z"
      },
      images: [
        {
          id: "img_p1",
          jobId: "job_partial",
          userId: "user_1",
          variationIndex: 1,
          storageKey: "k1",
          mimeType: "image/png",
          status: "READY",
          previewUrl: "/api/images/img_p1"
        },
        {
          id: "img_p2",
          jobId: "job_partial",
          userId: "user_1",
          variationIndex: 2,
          storageKey: "k2",
          mimeType: "image/png",
          status: "FAILED",
          errorMessage: "Gemini 503"
        }
      ]
    };

    const html = renderToStaticMarkup(
      React.createElement(AiStudioManager, {
        initialActiveJob: partialJob,
        initialEntitlement: { id: "ent_1", userId: "user_1", status: "RESERVED", reservedJobId: "job_partial" }
      })
    );

    assert.ok(html.includes("PARTIAL_FAILED"));
    assert.ok(html.includes("Retry (0/2)"));
    assert.ok(html.includes("Abandon &amp; Refund") || html.includes("Abandon & Refund"));
    assert.ok(html.includes("Gemini 503"));
  });

  it("validates workflows/saas_content_generation.json has no LinkedIn/Telegram nodes and uses AI Gateway models", () => {
    const wfPath = path.resolve(import.meta.dirname, "../../../workflows/saas_content_generation.json");
    const wf = JSON.parse(fs.readFileSync(wfPath, "utf-8"));

    assert.equal(wf.active, false);
    assert.ok(Array.isArray(wf.nodes) && wf.nodes.length >= 10);

    const nodeTypes = wf.nodes.map((n: any) => n.type);
    assert.ok(!nodeTypes.some((t: string) => /linkedIn|telegram/i.test(t)), "SaaS generation workflow must contain no LinkedIn or Telegram nodes");

    const openAiNodes = wf.nodes.filter((n: any) => n.type === "@n8n/n8n-nodes-langchain.lmChatOpenAi");
    const geminiNodes = wf.nodes.filter((n: any) => n.type === "@n8n/n8n-nodes-langchain.googleGemini");
    assert.equal(openAiNodes.length, 1);
    assert.equal(openAiNodes[0].parameters.model.value, "gpt-5.6-luna");
    assert.equal(geminiNodes.length, 2);
    assert.equal(geminiNodes[0].parameters.modelId.value, "models/gemini-3.1-flash-image");
    assert.equal(geminiNodes[1].parameters.modelId.value, "models/gemini-3.1-flash-image");
  });
});

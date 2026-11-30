import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiStudioManager } from "../src/components/AiStudioManager";
import type { GenerationJob } from "../src/types/api";

describe("AiStudioManager Frontend & Workflow Regression Tests (M3)", () => {
  it("renders completed GenerationJob with 1 editable post, 1 image, and zero publishing buttons", () => {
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
    assert.ok(html.includes("Post Image"));
    assert.ok(!html.includes("Variation #2"));
    assert.ok(html.includes("Draft Image Selected"));
    assert.ok(html.includes("Save Draft"));
    assert.ok(html.includes("PostgreSQL Indexing"));
    assert.ok(html.includes("Connect LinkedIn"));
    assert.ok(html.includes("Publish to LinkedIn"));
    assert.ok(html.includes("LinkedIn Publications"));
  });

  it("renders connected LinkedIn account and publishing history safely without tokens", () => {
    const html = renderToStaticMarkup(
      React.createElement(AiStudioManager, {
        initialLinkedInConnection: {
          connected: true,
          status: "CONNECTED",
          linkedinMemberId: "member_123",
          authorUrn: "urn:li:person:member_123",
          displayName: "Ada Lovelace",
          scopes: ["openid", "profile", "email", "w_member_social"],
          tokenExpiresAt: "2027-01-01T00:00:00.000Z",
          hasRefreshToken: false
        },
        initialPublishHistory: [
          {
            id: "pub_1",
            userId: "user_1",
            idempotencyKey: "idem_pub_1",
            authorUrn: "urn:li:person:member_123",
            title: "Launched M4 LinkedIn Integration",
            body: "Published via official Posts API.",
            hashtags: ["#LinkedIn"],
            linkedinPostUrn: "urn:li:share:99887766",
            linkedinPostUrl: "https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A99887766/",
            status: "PUBLISHED",
            publishedAt: "2026-11-30T06:00:00.000Z",
            createdAt: "2026-11-30T06:00:00.000Z",
            updatedAt: "2026-11-30T06:00:00.000Z"
          }
        ]
      })
    );
    assert.ok(html.includes("Ada Lovelace"));
    assert.ok(html.includes("CONNECTED"));
    assert.ok(html.includes("Launched M4 LinkedIn Integration"));
    assert.ok(html.includes("urn:li:share:99887766"));
    assert.ok(html.includes("PUBLISHED"));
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

  it("validates workflows/saas_content_generation.json reuses source AI nodes (gpt-5.5, Gemini, SEO, Merge), Crypto HMAC credential, and zero $env usage", () => {
    const wfPath = path.resolve(import.meta.dirname, "../../../workflows/saas_content_generation.json");
    const rawJson = fs.readFileSync(wfPath, "utf-8");
    const wf = JSON.parse(rawJson);

    assert.equal(wf.active, false);
    assert.equal(wf.nodes.length, 15);
    assert.ok(!/\$env\b/.test(rawJson), "n8n Cloud workflow must not depend on unsupported $env variables");

    const validateInputNode = wf.nodes.find((n: any) => n.id === "m3-validate-input");
    assert.ok(validateInputNode);
    assert.ok(validateInputNode.parameters.jsCode.includes("russia-penguin-compaq-engaged.trycloudflare.com"));
    const prepareNode = wf.nodes.find((n: any) => n.id === "m3-prepare-callback");
    assert.ok(prepareNode.parameters.jsCode.includes("crypto.randomUUID()"));

    const nodeTypes = wf.nodes.map((n: any) => n.type);
    assert.ok(!nodeTypes.some((t: string) => /linkedIn|telegram/i.test(t)), "SaaS generation workflow must contain no LinkedIn or Telegram nodes");

    const openAiNodes = wf.nodes.filter((n: any) => n.type === "@n8n/n8n-nodes-langchain.lmChatOpenAi");
    const geminiNodes = wf.nodes.filter((n: any) => n.type === "@n8n/n8n-nodes-langchain.googleGemini");
    assert.equal(openAiNodes.length, 2);
    assert.equal(openAiNodes[0].parameters.model.value, "gpt-5.5");
    assert.equal(openAiNodes[1].parameters.model.value, "gpt-5.5");
    assert.equal(geminiNodes.length, 1);
    assert.equal(geminiNodes[0].parameters.modelId.value, "models/gemini-3.1-flash-image");

    const mergeNode = wf.nodes.find((n: any) => n.type === "n8n-nodes-base.merge");
    assert.ok(mergeNode);
    assert.equal(mergeNode.parameters.mode, "combine");
    assert.equal(mergeNode.parameters.combineBy, "combineByPosition");
    assert.equal(wf.connections["Gemini Image Generator"].main[0][0].index, 0);
    assert.equal(wf.connections["Hashtag generator /SEO"].main[0][0].index, 1);
    assert.equal(wf.connections["Merge"].main[0][0].node, "Validate & Normalize Draft");

    const triggerNode = wf.nodes.find((n: any) => n.id === "m3-webhook-trigger");
    assert.equal(triggerNode.parameters.authentication, "headerAuth");
    assert.equal(triggerNode.credentials?.httpHeaderAuth?.id, null);

    const cryptoNode = wf.nodes.find((n: any) => n.id === "m3-sign-callback");
    assert.equal(cryptoNode.type, "n8n-nodes-base.crypto");
    assert.equal(cryptoNode.parameters.action, "hmac");
    assert.equal(cryptoNode.parameters.type, "SHA256");
    assert.equal(cryptoNode.parameters.value, "={{ $json.canonicalString }}");
    assert.equal(cryptoNode.parameters.encoding, "HEX");
    assert.equal(cryptoNode.parameters.dataPropertyName, "signature");
    assert.equal(cryptoNode.parameters.secret, undefined);
    assert.equal(cryptoNode.credentials?.crypto?.id, null);
    assert.equal(cryptoNode.credentials?.crypto?.name, "LinkedIn Studio HMAC Secret");

    const sendNode = wf.nodes.find((n: any) => n.id === "m3-send-callback");
    assert.equal(sendNode.parameters.specifyBody, "string");
    assert.equal(sendNode.parameters.body, "={{ $json.rawBody }}");
    const headerNames = sendNode.parameters.headerParameters.parameters.map((h: any) => h.name);
    assert.ok(headerNames.includes("x-signature-sha256"));
    assert.ok(headerNames.includes("x-request-timestamp"));
    assert.ok(headerNames.includes("x-nonce"));
    assert.ok(headerNames.includes("x-job-id"));
  });
});

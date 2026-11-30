# Resume-Ready Project Achievements — LinkedIn Studio

> **Evidence policy:** All claims below are grounded strictly in the implemented codebase, Prisma schema, CI workflow, and observed test suites. No unverified user counts, production traffic, engagement lift, or uptime percentages are claimed.

## 1. Two-Line Resume Description

**LinkedIn Studio — AI-Powered LinkedIn Content Automation Platform** (`React 19`, `TypeScript`, `Express 5`, `Prisma`, `Neon PostgreSQL`, `n8n`)  
Full-stack AI content automation platform that orchestrates TinyFish web research, AI post/image generation via n8n Cloud and BYOK providers, Neon S3 media storage, and direct LinkedIn OAuth 2.0 + Posts API publishing.

---

## 2. Technical Resume Bullet Points

- **Full-Stack Architecture & Persistence:** Engineered a multi-tenant TypeScript platform (`React 19`, `Vite 6`, `Express 5`, `Prisma ORM`) backed by Neon PostgreSQL and Neon S3-compatible object storage, isolating user drafts, research sessions, and publishing records per authenticated user.
- **LinkedIn OAuth 2.0 & Direct Publishing:** Implemented 3-legged LinkedIn OAuth 2.0 (`openid`, `profile`, `email`, `w_member_social`) with SHA-256 single-use state CSRF protection, AES-256-GCM encrypted token storage with key-ring rotation, and idempotent publishing (`POST /rest/posts` + `POST /rest/images?action=initializeUpload`) requiring explicit user confirmation.
- **Async AI Orchestration & Webhook Security:** Built a fail-closed n8n Cloud integration (`HMAC-SHA256` signed callbacks over `${timestamp}.${nonce}.${rawBody}`, PostgreSQL-backed nonce replay protection, SSRF-pinned `safeFetch`, and presigned S3 image uploads) alongside an isolated local mock n8n server for deterministic end-to-end testing.
- **Security Hardening & Quality Assurance:** Enforced `HttpOnly` `SameSite=Lax` JWT cookies, CSRF origin validation, per-route rate limiting, and a server-side Owner's Approval Password gate (`crypto.timingSafeEqual`); verified with automated unit, integration, and regression suites (`128` API tests, `9` Web tests, `15` root Node tests, and `14` Python workflow tests) plus GitHub Actions CI.

---

## 3. Concise Portfolio Description

**LinkedIn Studio** is a full-stack AI content creation and LinkedIn publishing workspace built with React 19, Vite 6, Express 5, Prisma, Neon PostgreSQL, and Neon Object Storage. Users can run TinyFish-powered web research, generate structured LinkedIn drafts and custom images (via a platform-free n8n Cloud pipeline or encrypted BYOK OpenAI/Gemini credentials), edit and preview drafts alongside private S3-hosted visuals, connect their LinkedIn account via OAuth 2.0, and explicitly publish text or image posts through LinkedIn's official REST APIs with full publishing history and idempotency protection.

---

## 4. LinkedIn Project Description

Built **LinkedIn Studio**, a full-stack AI-powered LinkedIn content automation platform (`React 19` + `TypeScript` + `Express 5` + `Prisma` + `Neon PostgreSQL` + `n8n`). Key engineering highlights include:
- Multi-stage AI draft & image generation with presigned Neon S3 uploads and `HMAC-SHA256` callback verification.
- 3-legged LinkedIn OAuth 2.0 with single-use state validation, AES-256-GCM token encryption at rest, and official Posts/Images REST API publishing.
- Automated testing across backend, frontend, security boundaries, and n8n workflow contracts in GitHub Actions CI.
- Deployment-ready configuration for Vercel (frontend) and Render (persistent Express backend).

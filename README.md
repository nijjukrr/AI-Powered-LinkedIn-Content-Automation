# LinkedIn Studio — AI-Powered LinkedIn Content Automation

[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express 5](https://img.shields.io/badge/Express-5.1-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-6.19-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Neon](https://img.shields.io/badge/Neon-PostgreSQL%20%2B%20S3-00E599?logo=postgresql&logoColor=black)](https://neon.tech/)
[![n8n](https://img.shields.io/badge/n8n-Orchestration-EA4B71?logo=n8n&logoColor=white)](https://n8n.io/)
[![LinkedIn API](https://img.shields.io/badge/LinkedIn-OAuth%202.0%20%2B%20Posts%20API-0A66C2?logo=linkedin&logoColor=white)](https://learn.microsoft.com/en-us/linkedin/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/nijjukrr/AI-Powered-LinkedIn-Content-Automation/actions/workflows/ci.yml/badge.svg)](https://github.com/nijjukrr/AI-Powered-LinkedIn-Content-Automation/actions/workflows/ci.yml)

> **A full-stack AI content creation and LinkedIn publishing platform** combining web research, structured post & image generation, private object storage, n8n workflow orchestration, and direct LinkedIn OAuth 2.0 publishing with explicit user confirmation.

**Live Application (Vercel Frontend):** [https://web-idqzujgc6-nijjukrrs-projects.vercel.app](https://web-idqzujgc6-nijjukrrs-projects.vercel.app)

### Current Deployment Status

| Component | Status | Notes |
| :--- | :--- | :--- |
| **Frontend (Vercel)** | Deployed | Accessible at [`web-idqzujgc6-nijjukrrs-projects.vercel.app`](https://web-idqzujgc6-nijjukrrs-projects.vercel.app) (currently gated by Vercel Deployment Protection / SSO) |
| **Backend (`apps/api` / Render)** | Prepared locally | Configured in [`render.yaml`](render.yaml); live Render service provisioning & [`vercel.json`](vercel.json) `/api/*` rewrite target pending |
| **Database & Storage (Neon)** | Provisioned & local-verified | Neon PostgreSQL (6 Prisma migrations) and Neon S3 verified locally; production Render wiring pending |
| **LinkedIn OAuth & Publishing** | Implemented & mock-tested | Tested with mocked LinkedIn APIs & Express routes; live production OAuth & publishing pending Render URL & Portal setup |
| **AI Generation & n8n Callbacks** | Local E2E verified | Verified end-to-end with `mock:n8n` + Neon S3; n8n Cloud `TRUSTED_CALLBACK_HOSTS` update pending permanent Render domain |

---

## 1. Project Overview

**LinkedIn Studio** is a production-minded full-stack application (`React 19` + `Vite 6` + `Express 5` + `Prisma` + `Neon PostgreSQL` + `Neon Object Storage` + `n8n Cloud`) built for creators, engineers, and technical teams who want to research topics, generate structured LinkedIn drafts with custom visuals, edit and preview posts, and publish directly to their LinkedIn profile under strict human-in-the-loop approval.

---

## 2. Demo

[![LinkedIn Studio Workflow Demo Preview](assets/demo/workflow-demo-preview.gif)](assets/demo/workflow-demo.mp4)

> **[Watch the full 1080p workflow demo video (01:15)](assets/demo/workflow-demo.mp4)**  
> *Note: GitHub renders the animated preview GIF inline; click the preview or link above to open or download the full MP4 video.*

---

## 3. Problem Statement

Publishing consistent, technical LinkedIn content normally requires juggling separate tools for topic research, copywriting, image generation, hashtag formatting, and manual posting—often without reliable draft persistence, idempotency, or credential isolation. LinkedIn Studio unifies these stages into a single authenticated workspace where AI handles drafting and visual creation while **explicit user confirmation** gates every live LinkedIn publication.

---

## 4. Key Features

### Implemented & Verified
- **Web Research (M2):** Automated, manual, and combined URL research via `TinyFishService` with SSRF filtering and a 10,000-character content guard.
- **AI Content & Image Generation (M3):**
  - **Platform Free Mode:** Dispatches async generation jobs to n8n Cloud (`workflows/saas_content_generation.json`) with presigned Neon S3 image upload URLs and `HMAC-SHA256` signed callbacks.
  - **BYOK Mode:** Supports user-supplied OpenAI and Google Gemini API keys encrypted at rest with AES-256-GCM.
  - **Local Mock n8n Server:** Isolated `mock:n8n` server (`apps/api/src/dev/mock-n8n-server.ts`) for deterministic end-to-end testing without consuming n8n Cloud executions.
- **Draft Editing & Media Preview:** Edit title, body, and hashtags; preview selected images served via short-lived presigned S3 redirects (`/api/images/:id`); retry partial failures or refund expired free entitlements.
- **LinkedIn OAuth 2.0 & Direct Publishing (M4):**
  - 3-legged OAuth 2.0 (`openid`, `profile`, `email`, `w_member_social`) with single-use SHA-256 `state` validation and OpenID Connect `/v2/userinfo` verification.
  - Direct publishing of text and image posts via LinkedIn's official `POST /rest/posts` and `POST /rest/images?action=initializeUpload` APIs.
  - Explicit confirmation dialog before publishing, `idempotencyKey` deduplication, publishing history (`LinkedInPublishRecord`), and secure disconnect/token clearing.
- **Security & Deployment Readiness:** `HttpOnly` `SameSite=Lax` JWT cookies, CSRF `Origin` checks, per-route rate limiters, optional `OWNER_APPROVAL_PASSWORD` gate for login/registration, and Vercel + Render deployment configs.

### Future Enhancements
- Multi-account LinkedIn organization (company page) publishing.
- Automated background cron worker for executing `PublishingSchedule` records directly against LinkedIn.
- LinkedIn post analytics ingestion (impressions/reactions) after Marketing Developer Platform approval.

---

## 5. System Architecture

```mermaid
flowchart LR
    U[User Browser] -->|HTTPS| V[Vercel SPA: React 19 + Vite 6]
    V -->|/api/* Rewrite| E[Render Persistent Node: Express 5]
    E -->|Prisma ORM| DB[(Neon PostgreSQL)]
    E -->|Presigned PUT/GET| S3[(Neon S3 Object Storage)]
    E -->|Webhook Dispatch| N8N[n8n Cloud / Local Mock n8n]
    N8N -->|Signed HMAC Callback| E
    E -->|Web Search / Extract| TF[TinyFish API]
    E -->|OAuth 2.0 + /rest/posts + /rest/images| LI[LinkedIn APIs]
```

---

## 6. Technology Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | React 19, Vite 6, TypeScript, Lucide Icons |
| **Backend** | Node.js (>=20), Express 5, TypeScript, Zod |
| **ORM & Database** | Prisma ORM (`6.19`), Neon PostgreSQL |
| **Object Storage** | Neon S3-Compatible Storage (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) |
| **Orchestration** | n8n Cloud (`workflows/saas_content_generation.json`, `workflows/linkedin_content_automation.json`) |
| **External APIs** | LinkedIn OAuth 2.0 & Posts/Images REST API, TinyFish API, OpenAI, Google Gemini |
| **Testing & CI** | Node built-in test runner (`tsx`), Supertest, Python `unittest`, GitHub Actions |
| **Deployment Target** | Vercel (Frontend) + Render (Persistent Express Backend) |

---

## 7. Core Lifecycles

1. **AI Content & Image Generation (`POST /api/generations`):**
   - Validates `executionMode` (`PLATFORM_FREE` or `BYOK`) and `idempotencyKey`.
   - In `PLATFORM_FREE`, reserves `FreeGenerationEntitlement`, creates a presigned S3 `PUT` URL (`StorageService`), and dispatches to n8n with `callbackUrl`.
   - n8n generates post copy, hashtags, and an image, uploads the image binary to Neon S3, and sends an `HMAC-SHA256` signed callback (`${timestamp}.${nonce}.${rawBody}`) to `POST /api/webhooks/n8n/callback`.
   - Express verifies signature, timestamp skew, and `WebhookNonce`, validates the uploaded image in S3, marks the job `COMPLETED`, and consumes the entitlement.
2. **LinkedIn OAuth 2.0 (`GET /api/auth/linkedin` → `/api/auth/linkedin/callback`):**
   - Generates a 32-byte random `state`, stores `sha256(state)` in `LinkedInOAuthState` (10-minute TTL, bound to `userId`), and redirects to LinkedIn.
   - Callback atomically consumes `state`, exchanges `code` server-side, verifies member identity via `/v2/userinfo`, encrypts tokens via AES-256-GCM (`encrypt()`), and stores `LinkedInConnection`.
3. **Direct LinkedIn Publishing (`POST /api/linkedin/publish`):**
   - Requires `confirmed: true`, valid `idempotencyKey`, and a `CONNECTED` account with `w_member_social`.
   - For image posts, downloads verified bytes from `StorageService`, initializes upload via `POST /rest/images?action=initializeUpload`, `PUT`s binary bytes, and publishes via `POST /rest/posts` (`LinkedIn-Version`, `X-Restli-Protocol-Version: 2.0.0`).
   - Persists `PUBLISHED` only after LinkedIn returns a confirmed post URN (`x-restli-id`).

---

## 8. API Documentation

| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Service health & `ownerApprovalRequired` flag |
| `POST /api/auth/register` | Public (+ Owner Gate) | Create user account & set `access_token` cookie |
| `POST /api/auth/login` | Public (+ Owner Gate) | Authenticate user & set `access_token` cookie |
| `GET /api/auth/me` | JWT / Cookie | Return current authenticated user |
| `POST /api/auth/logout` | Public | Clear `access_token` cookie |
| `GET /api/auth/linkedin` | JWT / Cookie | Start LinkedIn OAuth 2.0 flow (`?mode=json` or `302`) |
| `GET /api/auth/linkedin/callback` | OAuth `state` | Validate state, exchange code, persist encrypted token |
| `GET /api/auth/linkedin/status` | JWT / Cookie | Safe LinkedIn connection status (no tokens returned) |
| `DELETE /api/auth/linkedin` | JWT / Cookie | Disconnect LinkedIn & clear stored tokens |
| `POST /api/linkedin/publish` | JWT / Cookie | Publish confirmed text/image post to LinkedIn |
| `GET /api/linkedin/posts` | JWT / Cookie | List user's LinkedIn publishing history |
| `GET /api/linkedin/posts/:id` | JWT / Cookie | Get single LinkedIn publish record |
| `GET /api/entitlement` | JWT / Cookie | Get `PLATFORM_FREE` entitlement status |
| `GET / PUT / DELETE /api/providers` | JWT / Cookie | Manage encrypted BYOK OpenAI/Gemini keys |
| `POST / GET /api/generations` | JWT / Cookie | Create or list AI generation jobs |
| `GET /api/generations/:id` | JWT / Cookie | Get generation job, post, and image metadata |
| `PATCH /api/generations/:id/draft` | JWT / Cookie | Save edited draft title, body, hashtags, image |
| `POST /api/generations/:id/retry` | JWT / Cookie | Retry failed/partial generation job |
| `POST /api/generations/:id/refund` | JWT / Cookie | Abandon failed job & refund free entitlement |
| `GET /api/images/:id` | JWT / Cookie | Redirect (`302`) to short-lived presigned S3 image URL |
| `POST /api/webhooks/n8n/callback` | HMAC-SHA256 | Receive signed n8n generation callbacks |
| `GET / POST / PATCH / DELETE /api/schedules` | JWT / Cookie | Manage user publishing schedules |
| `POST / GET / DELETE /api/research` | JWT / Cookie | Run or inspect TinyFish web research sessions |

---

## 9. Local Installation (Windows PowerShell)

### Prerequisites
- Node.js `>=20` and npm
- Python `3.11+` (for workflow structural tests)
- PostgreSQL (Neon or local PostgreSQL)

### Setup Steps
```powershell
git clone https://github.com/nijjukrr/AI-Powered-LinkedIn-Content-Automation.git
cd AI-Powered-LinkedIn-Content-Automation

# 1. Install workspace dependencies
npm install

# 2. Copy environment templates and fill in your local values (never commit .env)
Copy-Item apps/api/.env.example apps/api/.env
Copy-Item apps/web/.env.example apps/web/.env

# 3. Generate Prisma client and apply migrations
npm run db:generate
npm run db:deploy

# 4. Start backend API (http://localhost:4000) and frontend (http://localhost:5173)
npm run dev:api
npm run dev:web

# Optional: run local mock n8n server on port 4010
npm run mock:n8n
```

See [`docs/environment-variables.md`](docs/environment-variables.md) for the full variable reference.

---

## 10. Testing & Production Builds

```powershell
# TypeScript & Vite production builds
npm run build:api
npm run build:web

# Backend unit, route & LinkedIn/n8n mock suites
npm run test --workspace @linkedin-studio/api

# Frontend component & workflow regression tests
npm run test --workspace @linkedin-studio/web

# Root Node & Python workflow validation suites
node --test tests/test_validate_post.test.js
node --test tests/test_webhook_ingress.test.js
python -m unittest discover -s tests -v
```

---

## 11. Deployment (Vercel + Render)

- **Frontend:** Vercel (`vercel.json` builds `apps/web/dist` and rewrites `/api/:path*` to the Render backend).
- **Backend:** Render persistent Node Web Service (`render.yaml`, health check `/api/health`).
- **Database & Storage:** Neon PostgreSQL + Neon S3-compatible storage.

Step-by-step setup, LinkedIn Developer Portal callback configuration, n8n production callback updates, and rollback steps are documented in [`docs/deployment-render-vercel.md`](docs/deployment-render-vercel.md).

---

## 12. Security Practices & Limitations

- **Token & Key Encryption:** LinkedIn OAuth tokens and BYOK provider keys are encrypted at rest with AES-256-GCM (`v1:<keyId>:<iv>:<tag>:<ciphertext>`) and support key-ring rotation (`ENCRYPTION_KEY_RING`). Tokens are never returned in API responses or logs.
- **OAuth & Auth Protections:** Single-use SHA-256 OAuth `state` bound to `userId`, `HttpOnly; SameSite=Lax` JWT cookies, CSRF `Origin` validation, rate limiters, and optional `OWNER_APPROVAL_PASSWORD` gate.
- **Webhook & SSRF Guards:** Inbound n8n callbacks require `HMAC-SHA256` signature, timestamp window check, and atomic PostgreSQL nonce deduplication; outbound URLs pass `safeFetch` DNS-rebinding checks.
- **Limitations:** Automated publishing requires LinkedIn Developer Portal approval for `Share on LinkedIn` (`w_member_social`) and `Sign In with LinkedIn using OpenID Connect`; scheduled cron records in `PublishingSchedule` do not yet run a background LinkedIn auto-publisher without manual/n8n trigger.

---

## 13. Project Evolution — Seven Engineering Milestones (M1–M7)

LinkedIn Studio evolved through seven progressive engineering milestones from a standalone n8n automation workflow into a full-stack AI content creation and LinkedIn publishing platform (`Research → Generate → Refine → Review → Publish → Manage`).

### M1 – Security Foundation & System Reliability
- Strengthened backend request validation, `HttpOnly` JWT cookie authentication, CSRF `Origin` checks, and rate limiting.
- Implemented fail-closed webhook handling with `HMAC-SHA256` signature verification and PostgreSQL-backed `WebhookNonce` replay protection.

### M2 – Intelligent Web Research
- Integrated **TinyFish** (`TinyFishService`) for `AUTO`, `MANUAL`, and `COMBINED` web research and content extraction.
- Added URL validation, DNS-rebinding SSRF protection (`safeFetch`), and a 10,000-character content-size guard connected to generation prompts.

### M3 – AI-Powered Content & Image Generation
- Integrated **n8n Cloud** (`workflows/saas_content_generation.json`) for asynchronous generation orchestration, alongside encrypted BYOK support for OpenAI and Google Gemini.
- Enforced structured generation of exactly **1 post and 1 image (`variationIndex: 1`)** per job, backed by Neon S3-compatible object storage, presigned upload/preview URLs, signed callbacks, and an isolated local `mock:n8n` server for deterministic E2E testing.

### M4 – LinkedIn OAuth 2.0 & Direct Publishing
- Implemented 3-legged LinkedIn OAuth 2.0 (`openid`, `profile`, `email`, `w_member_social`) with single-use SHA-256 `state` binding, AES-256-GCM encrypted token storage, and clean account disconnection.
- Integrated LinkedIn's official `POST /rest/posts` and `POST /rest/images?action=initializeUpload` APIs with explicit user confirmation, `idempotencyKey` deduplication, and persistent publishing history.

### M5 – Draft Management & Content Refinement
- Enabled full draft editing and persistence (`title`, `body`, `hashtags`, `selectedImageId`) with live LinkedIn post and media preview before publishing.
- Added retry and entitlement-refund recovery paths for failed or partial generation jobs.

### M6 – Scheduling & Workflow Management
- Implemented user-scoped `PublishingSchedule` CRUD management (5-field cron + IANA timezone validation) and manual n8n webhook triggers.
- Preserved Telegram delivery alerts in the standalone `workflows/linkedin_content_automation.json` workflow; automated background cron publishing directly to LinkedIn remains a future enhancement.

### M7 – Dashboard, Integration & Quality Finalization
- Unified Research, AI Content Studio, Draft Editor, LinkedIn Connection/Publishing, Publishing History, and Schedules inside the React 19 dashboard with a red-and-black theme and an optional server-side `OWNER_APPROVAL_PASSWORD` gate.
- Validated with automated backend, frontend, Node, and Python test suites, GitHub Actions CI, portfolio documentation, and Vercel + Render deployment preparation.

---

## 14. License

This project is licensed under the **MIT License** — see [`LICENSE`](LICENSE).

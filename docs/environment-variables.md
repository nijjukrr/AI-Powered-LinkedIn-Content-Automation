# Environment Variable Matrix

> **Security rule:** Never commit `.env` files or real secret values to Git. Never prefix backend secrets with `VITE_`, because Vite inlines `VITE_*` variables into client-side JavaScript bundles.

## Backend (`apps/api` — Render / Local Node)

| Variable | Purpose | Required | Scope | Sensitive | Where Configured |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `NODE_ENV` | Runtime mode (`development`, `test`, `production`) | Yes | Dev / Prod | No | Render Env / `.env` |
| `PORT` | HTTP port bound by Express (`4000` local, `10000` Render) | Yes | Dev / Prod | No | Render Env / `.env` |
| `HOST` | Bind address (defaults to `0.0.0.0`) | Optional | Dev / Prod | No | Render Env / `.env` |
| `DATABASE_URL` | Neon PostgreSQL connection string (`sslmode=require`) | Yes | Dev / Prod | **Yes** | Render Secret / `.env` |
| `CLIENT_ORIGIN` | Allowed CORS origin & OAuth redirect target (Vercel URL in prod) | Yes | Dev / Prod | No | Render Env / `.env` |
| `PUBLIC_API_BASE_URL` | Public HTTPS base URL of Express API for n8n callbacks | Yes | Dev / Prod | No | Render Env / `.env` |
| `JWT_SECRET` | HMAC signing secret for `access_token` JWTs (min 32 chars) | Yes | Dev / Prod | **Yes** | Render Secret / `.env` |
| `ENCRYPTION_KEY` | 256-bit hex/base64 AES-256-GCM key for BYOK & LinkedIn tokens | Yes (or Ring) | Dev / Prod | **Yes** | Render Secret / `.env` |
| `ENCRYPTION_KEY_RING` | JSON map of `{keyId: key}` for zero-downtime key rotation | Optional | Prod | **Yes** | Render Secret |
| `ENCRYPTION_PRIMARY_KEY_ID` | Active `keyId` inside `ENCRYPTION_KEY_RING` | Optional | Prod | No | Render Env |
| `OWNER_APPROVAL_PASSWORD` | Optional server-side password gating register & login | Optional | Dev / Prod | **Yes** | Render Secret / `.env` |
| `N8N_WEBHOOK_URL` | n8n schedule-trigger webhook URL | Optional (M1) | Dev / Prod | No | Render Env / `.env` |
| `N8N_GENERATION_WEBHOOK_URL` | n8n SaaS content-generation webhook URL | Yes (M3 Free) | Dev / Prod | No | Render Env / `.env` |
| `N8N_WEBHOOK_SECRET` | Shared HMAC-SHA256 & inbound token secret (min 32 chars) | Yes | Dev / Prod | **Yes** | Render Secret / `.env` |
| `TINYFISH_API_KEY` | TinyFish Web Research API key (M2) | Yes (M2) | Dev / Prod | **Yes** | Render Secret / `.env` |
| `AWS_ENDPOINT_URL_S3` | Neon S3-compatible object storage endpoint URL | Yes (Prod) | Prod / Dev | No | Render Env / `.env` |
| `AWS_ACCESS_KEY_ID` | Neon S3 access key ID | Yes (Prod) | Prod / Dev | **Yes** | Render Secret / `.env` |
| `AWS_SECRET_ACCESS_KEY` | Neon S3 secret access key | Yes (Prod) | Prod / Dev | **Yes** | Render Secret / `.env` |
| `AWS_REGION` | S3 region (e.g., `us-east-2`) | Yes (Prod) | Prod / Dev | No | Render Env / `.env` |
| `S3_BUCKET_NAME` | Private bucket name for generated images | Yes (Prod) | Prod / Dev | No | Render Env / `.env` |
| `LINKEDIN_CLIENT_ID` | LinkedIn Developer App OAuth 2.0 Client ID | Yes (M4) | Dev / Prod | No | Render Env / `.env` |
| `LINKEDIN_CLIENT_SECRET` | LinkedIn Developer App OAuth 2.0 Client Secret | Yes (M4) | Dev / Prod | **Yes** | Render Secret / `.env` |
| `LINKEDIN_REDIRECT_URI` | Exact OAuth callback URL (`https://<api>/api/auth/linkedin/callback`) | Yes (M4) | Dev / Prod | No | Render Env / `.env` |
| `LINKEDIN_API_VERSION` | LinkedIn REST API version header (`YYYYMM`, default `202502`) | Optional | Dev / Prod | No | Render Env / `.env` |
| `LINKEDIN_SCOPES` | Space/comma-separated OAuth scopes (default `openid profile email w_member_social`) | Optional | Dev / Prod | No | Render Env |
| `OPENAI_TEXT_MODEL` | Default OpenAI model ID for BYOK text generation | Optional | Dev / Prod | No | Render Env / `.env` |
| `GEMINI_IMAGE_MODEL` | Default Gemini model ID for BYOK image generation | Optional | Dev / Prod | No | Render Env / `.env` |
| `PLATFORM_FREE_ENABLED` | Global kill switch for `PLATFORM_FREE` mode (`true`/`false`) | Optional | Dev / Prod | No | Render Env / `.env` |
| `PLATFORM_FREE_DAILY_LIMIT` | Optional global UTC daily cap on `PLATFORM_FREE` jobs | Optional | Prod | No | Render Env |
| `PLATFORM_FREE_MAX_TOTAL` | Optional global total cap on `PLATFORM_FREE` jobs | Optional | Prod | No | Render Env |
| `REQUIRE_EMAIL_VERIFICATION_FOR_FREE` | Require verified email before `PLATFORM_FREE` (`false` default) | Optional | Prod | No | Render Env |
| `DISABLE_RATE_LIMITS` | Bypass rate limiters during automated tests only (`true`/`false`) | Test only | Test | No | Test runner only |

## Frontend (`apps/web` — Vercel)

| Variable | Purpose | Required | Scope | Sensitive | Where Configured |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `VITE_API_BASE_URL` | API base URL (defaults to `/api` for Vite proxy & Vercel `/api/*` rewrite) | Optional | Dev / Prod | No | Vercel Env (if not using `/api/*` rewrite) |

## Local Mock n8n (`apps/api/src/dev/mock-n8n-server.ts` — Dev Only)

| Variable | Purpose | Required | Scope | Sensitive | Where Configured |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `MOCK_N8N_PORT` | Local mock server port (default `4010`) | Optional | Dev | No | Local shell / `.env` |
| `MOCK_N8N_SCENARIO` | Mock scenario (`success`, `content_failure`, `image_upload_failure`, `callback_http_failure`, `delayed`, `duplicate_callback`) | Optional | Dev | No | Local shell |
| `MOCK_N8N_DELAY_MS` | Artificial delay in ms for `delayed` scenario (default `500`) | Optional | Dev | No | Local shell |

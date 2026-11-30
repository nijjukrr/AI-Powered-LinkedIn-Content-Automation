# Deployment Guide: Vercel (Frontend) + Render (Backend)

> **Status:** Prepared locally (`vercel.json`, `render.yaml`, and server startup scripts are ready). Live cloud provisioning, secret configuration, and deployment have **not** been executed yet.

## 1. Architecture Overview

- **Frontend (Vercel):** Serves the React 19 + Vite 6 SPA from `apps/web/dist` and rewrites `/api/:path*` to the Render Express 5 backend so `HttpOnly; SameSite=Lax` authentication cookies and CSRF `Origin` checks work first-party without cross-site cookie rejections.
- **Backend (Render Web Service):** Runs `apps/api` as a persistent Node.js (>=20) Express 5 server with `trust proxy` enabled, graceful `SIGTERM`/`SIGINT` shutdown, Prisma ORM migrations on startup, and `/api/health` health checks.
- **Database & Storage (Neon):** Neon PostgreSQL for relational state (`Prisma`) and Neon S3-Compatible Object Storage for private image assets.
- **Orchestration & Publishing:** n8n Cloud (`workflows/saas_content_generation.json`) for `PLATFORM_FREE` generation callbacks and LinkedIn OAuth 2.0 + Posts/Images REST APIs for direct publishing.

---

## 2. Step 1 — Deploy Backend (`apps/api`) on Render

1. Create a new **Web Service** on Render (or import [`render.yaml`](../render.yaml)) connected to `nijjukrr/AI-Powered-LinkedIn-Content-Automation`.
2. Verify service settings:
   - **Runtime:** `Node` (Node 20+)
   - **Root Directory:** *(repository root)*
   - **Build Command:** `npm install && npm run db:generate && npm run build:api`
   - **Pre-Deploy Command (`starter`+ plans):** `npm run db:deploy` *(If using Render's Free tier where `preDeployCommand` is unavailable, omit it and run `npm run db:deploy` manually from a local/CI shell against Neon before deploying new migrations—never run `prisma migrate deploy` inside `startCommand` on every restart.)*
   - **Start Command:** `npm run start --workspace @linkedin-studio/api`
   - **Health Check Path:** `/api/health`
3. Configure all required backend secrets and environment variables from [`docs/environment-variables.md`](environment-variables.md) in the Render Dashboard (never commit real secrets).
   - Set `PUBLIC_API_BASE_URL` to your permanent Render HTTPS URL, e.g. `https://linkedin-studio-api.onrender.com` (do **not** use a temporary Cloudflare Quick Tunnel URL).
   - Set `CLIENT_ORIGIN` to your Vercel production URL, e.g. `https://your-app.vercel.app`.
   - Set `OWNER_APPROVAL_PASSWORD` to protect public registration and login.

---

## 3. Step 2 — Deploy Frontend (`apps/web`) on Vercel

1. Before deploying, update the `/api/:path*` destination in [`vercel.json`](../vercel.json) from `https://REPLACE_WITH_YOUR_RENDER_SERVICE.onrender.com/api/:path*` to your actual Render backend URL (for example `https://linkedin-studio-api.onrender.com/api/:path*`).
2. Import the repository into Vercel:
   - **Framework Preset:** `Vite` (or `Other` using `vercel.json`)
   - **Install Command:** `npm install`
   - **Build Command:** `npm run build:web`
   - **Output Directory:** `apps/web/dist`
3. Leave `VITE_API_BASE_URL` unset when using the `vercel.json` `/api/:path*` rewrite so the browser sends all API requests to `/api` on the same origin.
4. Deploy a **Preview** deployment first, verify `/api/health`, login with Owner's Approval Password, and SPA routing, then promote to **Production**.

---

## 4. Step 3 — Update LinkedIn Developer Portal & n8n Cloud

1. **LinkedIn Developer Portal:**
   - Open your app → **Auth → OAuth 2.0 settings → Authorized redirect URLs**.
   - Add the exact production callback URL:
     `https://<your-vercel-domain>/api/auth/linkedin/callback` (if routing via Vercel rewrite) or `https://<your-render-service>.onrender.com/api/auth/linkedin/callback` — matching `LINKEDIN_REDIRECT_URI` on Render **character-for-character**.
2. **n8n Cloud (`workflows/saas_content_generation.json`):**
   - Update `TRUSTED_CALLBACK_HOSTS` in the workflow's callback-host check to include your permanent Render hostname (replacing any temporary `*.trycloudflare.com` host).
   - Ensure `N8N_GENERATION_WEBHOOK_URL` on Render points to the **production** `/webhook/saas-content-generation` URL (not `/webhook-test/`).

---

## 5. Production Verification Checklist

- [ ] `GET https://<vercel-domain>/api/health` returns `200` with `{"status":"ok","service":"linkedin-studio-api","ownerApprovalRequired":true}`.
- [ ] Unauthenticated requests to `/api/schedules`, `/api/generations`, and `/api/auth/linkedin/status` return `401`.
- [ ] Sign-in / registration rejects missing or wrong Owner's Approval Password with `403`.
- [ ] `GET /api/auth/linkedin?mode=json` returns a valid LinkedIn OAuth URL with the production `redirect_uri`.
- [ ] No `localhost` or `trycloudflare.com` URLs remain in production Render/Vercel settings.

---

## 6. Rollback Procedure

- **Vercel Frontend:** In the Vercel Dashboard → **Deployments**, click **Promote to Production** on the previous healthy deployment.
- **Render Backend:** In the Render Dashboard → **Events / Deploys**, click **Rollback** to redeploy the previous working commit.
- **Database:** Never run `prisma migrate reset` on production. All migrations are additive; if a code rollback is needed, keep applied additive tables intact.

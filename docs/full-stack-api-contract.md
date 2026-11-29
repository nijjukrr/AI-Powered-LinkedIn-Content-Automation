# Initial API Contract

Base URL during local development: `http://localhost:4000/api`

## Health

- `GET /health`
- Returns `{ "status": "ok", "service": "linkedin-studio-api" }`

## Generate post (reserved)

- `POST /posts/generate`
- Request: `{ "topic": string, "audience"?: string, "tone"?: "professional" | "conversational" | "thought-leadership", "includeHashtags"?: boolean }`
- Currently returns HTTP 501 until a server-side AI provider adapter is configured.

## Trigger n8n (starter)

- `POST /automation/trigger`
- Requires `N8N_WEBHOOK_URL` on the server.
- Currently sends a minimal event payload. Add authenticated user context, input validation, per-user authorization, idempotency and signed callback handling before production.

## Next endpoints

- `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`
- `GET /posts`, `POST /posts`, `GET /posts/:id`, `PATCH /posts/:id`, `DELETE /posts/:id`
- `POST /posts/:id/approve`, `POST /posts/:id/schedule`
- `POST /integrations/linkedin/connect`, `GET /integrations/linkedin/callback`
- `POST /webhooks/n8n/execution`

Every post query must be scoped to the authenticated user. Never trust a user ID supplied by the browser as the authorization decision.

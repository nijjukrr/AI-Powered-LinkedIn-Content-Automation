# Initial API Contract

Base URL: `http://localhost:4000/api`

## Health

- `GET /health`
- Returns `{ "status": "ok", "service": "linkedin-studio-api" }`.

## Generate post (reserved)

- `POST /posts/generate`
- Request: `{ "topic": string, "audience"?: string, "tone"?: "professional" | "conversational" | "thought-leadership", "includeHashtags"?: boolean }`.
- Currently returns HTTP 501 until a server-side AI provider adapter is configured.

## Schedule API (planned)

- `POST /schedules`: create recurrence, timezone and publishing mode.
- `GET /schedules`: list the authenticated user's schedules.
- `PATCH /schedules/:id`: edit timing, recurrence, enabled state or publishing mode.
- `DELETE /schedules/:id`: disable/remove a schedule.

Publishing mode is stored per schedule:

- `AUTO_PUBLISH`
- `REQUIRE_APPROVAL`

The API validates and persists the enum. At execution time, backend/workflow reads the stored schedule value and enforces it.

## n8n trigger (starter)

- `POST /automation/trigger`
- Requires `N8N_WEBHOOK_URL` server-side. Current implementation sends a minimal event; production requires authenticated user context, schedule lookup, idempotency and signed callbacks.

## Next endpoints

- `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`
- `GET /posts`, `POST /posts`, `GET /posts/:id`, `PATCH /posts/:id`, `DELETE /posts/:id`
- `POST /posts/:id/approve`, `POST /posts/:id/reject`
- `POST /integrations/linkedin/connect`, `GET /integrations/linkedin/callback`
- `POST /webhooks/n8n/execution`

Every post and schedule query must be scoped to the authenticated user. Never trust a user ID supplied by the browser as the authorization decision.

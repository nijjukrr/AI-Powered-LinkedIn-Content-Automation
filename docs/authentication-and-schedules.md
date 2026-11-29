# Authentication and Schedule API

All endpoints use the `/api` prefix.

## Authentication

- `POST /auth/register`: create account; password must be at least 12 characters. Sets `access_token` HttpOnly cookie and returns Bearer token.
- `POST /auth/login`: verify credentials. Sets `access_token` HttpOnly cookie and returns Bearer token.
- `GET /auth/me`: current account, accepts `Cookie: access_token=...` or `Authorization: Bearer <accessToken>`.
- `POST /auth/logout`: clears the `access_token` HttpOnly cookie.

Access tokens are JWTs with an eight-hour lifetime. Passwords are hashed with bcryptjs (12 rounds). Authentication cookies are set with `HttpOnly`, `SameSite=Lax`, and `Secure` (in production). Configure a random `JWT_SECRET` of at least 32 characters.

This milestone does not yet include refresh tokens, email verification, password reset, MFA, or rate limiting. Do not describe it as production-grade authentication.

## Schedules (JWT required)

- `GET /schedules`: list only the signed-in user's schedules.
- `POST /schedules`: create a schedule.
- `PATCH /schedules/:id`: update only an owned schedule.
- `DELETE /schedules/:id`: delete only an owned schedule.
- `POST /schedules/:id/trigger`: manually trigger an enabled owned schedule in n8n.

Create body:

```json
{
  "name": "Weekday posts",
  "timezone": "Asia/Kolkata",
  "cronExpression": "0 9 * * 1-5",
  "enabled": true,
  "publishingMode": "REQUIRE_APPROVAL"
}
```

Publishing mode is stored independently on each schedule. `AUTO_PUBLISH` and `REQUIRE_APPROVAL` are both valid. The API reads the stored schedule record and forwards its value to n8n; it does not trust a browser-supplied mode in the trigger request.

## n8n-only AI generation and provider strategy

n8n remains the only AI orchestration/generation engine. The API does not call AI providers directly from the browser or backend. The authenticated manual trigger forwards the supported provider capability list: `OPENAI`, `GEMINI`, `MISTRAL`, and `HUGGING_FACE`.

This is an integration contract, not proof that the current n8n workflow already contains provider-selection branches. The existing workflow uses configured OpenAI-compatible model nodes and a Gemini image node. Configure provider credentials in n8n, not in the web app or repository. A follow-up workflow change must implement provider selection/fallback and pass the selected provider into the appropriate text/image generation nodes.

## Security still required before public launch

- Rate-limit register/login and webhook-trigger endpoints.
- Add refresh-token rotation/revocation, email verification and password reset.
- Validate cron expressions and timezone identifiers against supported values.
- Add request IDs, audit logs and idempotency keys for n8n triggers.
- Authenticate n8n callbacks and verify webhook secrets.
- Add CSRF protection if switching to cookie-based sessions.
- Enforce HTTPS and secret rotation.

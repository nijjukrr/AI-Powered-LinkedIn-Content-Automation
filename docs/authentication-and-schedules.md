# Authentication and Schedule API Architecture

All endpoints use the `/api` prefix.

## 1. Authentication Architecture

- `POST /auth/register`: Create account. Password must be at least 12 characters. Sets `access_token` as an `HttpOnly`, `SameSite=Lax`, `Secure` (production) cookie and returns user object in JSON (does not expose raw JWT in JSON body to browser).
- `POST /auth/login`: Verify credentials. Sets `access_token` cookie and returns user profile.
- `GET /auth/me`: Current authenticated account, verified via `Cookie: access_token=...` or `Authorization: Bearer <token>`.
- `POST /auth/logout`: Clears the `access_token` cookie with matching cookie options.

### Security Implementation Details:
- **Cookie Attributes**:
  - `HttpOnly: true` (prevents XSS exfiltration).
  - `SameSite: Lax` (prevents cross-site cookie leaks while supporting top-level navigation).
  - `Secure: true` in production environments.
  - `Path: /`.
  - Max-Age / Expiry: 8 hours (28,800 seconds).
- **Password Hashing**: bcryptjs with cost factor 12.
- **Server Identity**: `userId` is derived exclusively from verified JWT subject (`payload.sub`). Client-provided `userId` parameters are never trusted.

## 2. CSRF & CORS Protection Strategy

- **CORS**: Configured with strict origin matching (`CLIENT_ORIGIN`, defaults to `http://localhost:5173`) and `credentials: true`. Wildcards with credentials are explicitly prohibited.
- **CSRF Protection Policy**:
  - State-changing requests (`POST`, `PATCH`, `DELETE`) are inspected by `csrfProtection` middleware.
  - Non-browser clients authenticating via explicit `Authorization: Bearer <token>` headers bypass Origin checks.
  - Browser cookie authentication requests:
    - If an `Origin` header is provided, it must strictly match `CLIENT_ORIGIN`. Mismatched origins return HTTP 403 (`Invalid request origin`).
    - In production (`NODE_ENV === "production"`), requests with `Sec-Fetch-Site: cross-site` or missing `Origin` headers are rejected with HTTP 403.
  - Safe idempotent methods (`GET`, `HEAD`, `OPTIONS`) are exempt.

## 3. Schedules & Recurrence Validation

- `GET /schedules`: Lists only the authenticated user's schedules (`where: { userId }`).
- `POST /schedules`: Creates a schedule.
- `PATCH /schedules/:id`: Updates an owned schedule.
- `DELETE /schedules/:id`: Deletes an owned schedule.
- `POST /schedules/:id/trigger`: Manually triggers an enabled, owned schedule in n8n.

### Validation Rules:
1. **Cron Expression Validation**:
   - Backend enforces 5-field standard cron format (`minute hour dom month dow`) parsed and verified via the maintained `cron-parser` library.
   - Rejects malformed strings, out-of-range fields (e.g. hour > 23, minute > 59, month > 12), and arbitrary text.
2. **Timezone Validation**:
   - Evaluated using standard IANA timezone validation (`Intl.DateTimeFormat(undefined, { timeZone })`).
   - Supports timezones including `Asia/Kolkata`, `America/New_York`, `Europe/London`, `UTC`, and rejects invalid timezone strings.
3. **Schedule-Level Publishing Mode Setting**:
   - `AUTO_PUBLISH`: Saved preference indicating the workflow should publish immediately upon generation.
   - `REQUIRE_APPROVAL`: Saved preference indicating drafts should be held for human review.
   - **Important Note**: In Milestone 2, `REQUIRE_APPROVAL` is an independently stored database preference on the schedule model. The complete interactive draft approval queue and approval-before-publish gating workflow is scheduled for Milestone 3.

Example payload:
```json
{
  "name": "Weekday Engineering Posts",
  "timezone": "Asia/Kolkata",
  "cronExpression": "0 9 * * 1-5",
  "enabled": true,
  "publishingMode": "REQUIRE_APPROVAL"
}
```

## 4. n8n Isolation & AI Provider Strategy

- **Architectural Boundary**: React → Express API → PostgreSQL/Prisma → n8n → AI providers.
- **No Direct AI Provider Calls**: Neither the React web application nor the Express backend directly invoke OpenAI, Google Gemini, Mistral, or Hugging Face.
- **Trigger Execution**: The authenticated manual trigger forwards the schedule metadata and provider capability list (`["OPENAI", "GEMINI", "MISTRAL", "HUGGING_FACE"]`) to n8n.
- **Webhook Security Note**: If configured, `N8N_WEBHOOK_SECRET` is forwarded via the `x-automation-secret` header to n8n. When unconfigured, the header is omitted. Upstream n8n webhook failures return HTTP 502 with sanitized diagnostic status.

## 5. Environment Variables

| Variable | Required | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (`postgresql://USER:PASSWORD@HOST:5432/db`) |
| `JWT_SECRET` | Yes | Minimum 32-character secret for signing access tokens |
| `CLIENT_ORIGIN` | No | Frontend origin (default: `http://localhost:5173`) |
| `NODE_ENV` | No | Environment mode (`development` or `production`) |
| `N8N_WEBHOOK_URL` | No | Webhook URL for n8n trigger execution |
| `N8N_WEBHOOK_SECRET`| No | Shared secret header (`x-automation-secret`) for webhook validation |
| `VITE_API_BASE_URL` | No | Frontend API proxy base URL (default: `/api`) |

## 6. Security & Infrastructure Road Ahead

Before public internet deployment:
- Add refresh token rotation and revocation.
- Add email verification and password reset workflows.
- Configure IP-based rate limiting on `/api/auth/*` and trigger routes.
- Enforce full HTTPS certificate termination with HSTS headers.

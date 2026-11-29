# Full-Stack Architecture

## Design principle

Keep n8n as the orchestration service. The web app owns the user experience; the API is the security boundary; PostgreSQL is the source of truth for users, posts, schedules and execution records.

## Request flow

1. User configures a schedule in the React dashboard, including publishing mode.
2. Express authenticates and authorizes the user (required next milestone).
3. API persists the schedule and its publishing mode in PostgreSQL.
4. At the scheduled time, the backend dispatches a trusted schedule ID to n8n.
5. n8n generates topic, copy, image and hashtags, then validates the post.
6. Workflow retrieves the stored publishing mode:
   - `AUTO_PUBLISH`: publish the validated post.
   - `REQUIRE_APPROVAL`: save as pending approval and notify the user.
7. Approval goes through the authenticated API, which checks schedule/post ownership and status before triggering publication.
8. A secured n8n callback updates execution and post status.

## Components

- React + Vite + TypeScript: dashboard, editor and schedule configuration.
- Express + TypeScript: REST API and trust boundary.
- PostgreSQL + Prisma: persistence.
- n8n: orchestration and execution.
- AI adapters: provider-neutral text/image generation.
- LinkedIn: publishing, subject to granted API permissions.
- Object storage: generated image assets.

## Schedule settings

Each schedule stores owner, timezone, recurrence, enabled state, and `publishingMode: AUTO_PUBLISH | REQUIRE_APPROVAL`. Approval is not a mandatory global gate; users choose independently per schedule.

## Post lifecycle

```text
AUTO_PUBLISH:
DRAFT -> SCHEDULED -> PUBLISHING -> PUBLISHED
                                  \-> FAILED

REQUIRE_APPROVAL:
DRAFT -> PENDING_APPROVAL -> APPROVED -> PUBLISHING -> PUBLISHED
                         \-> REJECTED / DRAFT
                                               \-> FAILED
```

## Security

Never expose n8n webhook secrets, LinkedIn access tokens, AI keys, or database credentials to the browser. Add user-scoped authorization, rate limits, webhook authentication, idempotency, encrypted token storage and audit trails before multi-user production use.

The backend/workflow must read and enforce the stored schedule mode. Do not trust an unverified publishing mode supplied by a browser request at execution time.

## Implementation status

The React dashboard and API are initial foundations. The selector is not persisted yet. Authentication, schedule CRUD, AI provider calls, migrations, callbacks, LinkedIn OAuth and production scheduling remain planned.

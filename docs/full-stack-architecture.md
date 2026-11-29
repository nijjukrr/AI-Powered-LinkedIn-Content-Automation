# Full-Stack Architecture

## Design principle

Keep n8n as an orchestration service. The web application owns user experience and persisted product data; the API is the trust boundary; PostgreSQL is the source of truth for users, posts, and execution records.

## Request flow

1. A user works in the React dashboard.
2. The browser calls the Express API.
3. The API authenticates and authorizes the user (authentication is a required next milestone).
4. The API persists draft and schedule state in PostgreSQL.
5. The API calls an AI provider adapter or triggers an n8n webhook.
6. n8n executes topic ideation, content creation, image generation, hashtag generation, validation, and configured delivery.
7. A secured callback updates execution and post status in the API.
8. The dashboard reads persisted status from the API.

## Components

- **React + Vite + TypeScript:** dashboard and editor.
- **Express + TypeScript:** REST API and integration boundary.
- **PostgreSQL + Prisma:** relational persistence.
- **n8n:** schedule and workflow orchestration.
- **AI adapters:** provider-neutral boundary for text/image generation.
- **LinkedIn:** publishing integration, subject to the app's granted permissions and API access.
- **Object storage:** durable generated-image storage.

## Data model

- `User`: account identity and password hash.
- `Post`: owner, title, body, hashtags, asset URL, lifecycle status, schedule, and published reference.
- `AutomationExecution`: workflow name, external execution ID, status, request/response metadata, errors and timestamps.

## Post lifecycle

```text
DRAFT -> PENDING_APPROVAL -> APPROVED -> SCHEDULED -> PUBLISHING -> PUBLISHED
                                                               \-> FAILED
```

The product must not publish a post simply because generation completed. Publishing should be an explicit user setting and authorization decision.

## Security boundary

Never expose n8n webhook URLs with secrets, LinkedIn access tokens, AI keys, or database credentials to the browser. Add authentication, per-user data isolation, rate limits, webhook authentication, idempotency, encrypted token storage, and audit trails before multi-user production use.

## Current vs planned

The React dashboard and API scaffold are initial foundations only. Authentication, AI provider calls, database migrations, callback processing, LinkedIn OAuth, and production scheduling remain planned work.

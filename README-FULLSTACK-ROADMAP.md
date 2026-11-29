# LinkedIn AI Studio — Full-Stack Expansion

This repository is evolving from an n8n automation into an open-source full-stack application.

## Current implementation

- Existing n8n workflow remains the automation engine.
- `apps/web` is a React + Vite + TypeScript dashboard starter.
- `apps/api` is an Express + TypeScript API starter.
- `apps/api/prisma/schema.prisma` defines PostgreSQL models, including per-schedule publishing mode.

## Local development

Requirements: Node.js 20+, npm, PostgreSQL and n8n.

```bash
npm install
cp apps/api/.env.example apps/api/.env
```

Set `DATABASE_URL` and server-side integration settings in `apps/api/.env`. Never commit real secrets.

Run API and dashboard in separate terminals:

```bash
npm run dev:api
npm run dev:web
```

Open http://localhost:5173. API health: http://localhost:4000/api/health.

Database commands:

```bash
npm run db:generate
npm run db:migrate
```

## Per-schedule publishing preference

Each publishing schedule stores one mode:

- `AUTO_PUBLISH`: publish automatically after content validation.
- `REQUIRE_APPROVAL`: save as pending approval and wait for the user's decision.

Approval is optional and configured independently for every schedule. The backend/workflow must enforce the stored value; frontend state alone is not a security boundary.

## Current implementation status

- Dashboard foundation and per-schedule publishing mode selector are present; the selector is still a UI preview and does not persist yet.
- API now includes account registration/login, JWT-protected current-user lookup, user-scoped schedule CRUD, and a manual trigger that looks up the stored schedule mode before sending it to n8n.
- Passwords are bcrypt-hashed; access tokens expire after eight hours.
- AI generation remains n8n-only. The trigger contract lists OpenAI, Gemini, Mistral and Hugging Face as supported provider families, but the current n8n workflow has not yet been extended with dynamic provider selection/fallback.
- Dashboard post rows and metrics remain sample data. Post CRUD, migrations, secure n8n callbacks, LinkedIn OAuth, refresh-token rotation, rate limiting and production scheduling are not implemented.

This is an early development milestone, not production-ready software. See [Authentication and Schedule API](docs/authentication-and-schedules.md).

## Security requirements

Never commit .env files, API keys, OAuth tokens, personal LinkedIn identifiers, Telegram chat IDs, or unredacted n8n exports. Keep credentials server-side. Add authentication, user-scoped authorization, signed webhooks, rate limits, idempotency, audit logs and token encryption before public deployment.

## Milestones

1. Authentication and user-scoped post/schedule CRUD.
2. Prisma migrations and integration tests.
3. Provider-neutral AI adapters.
4. n8n trigger, secure callback and execution tracking.
5. Enforce each schedule's publishing mode.
6. LinkedIn OAuth and publishing after reviewing platform permissions.
7. Deployment, observability and security review.

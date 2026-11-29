# Full-Stack Expansion Roadmap

This repository is evolving from an n8n automation into a full-stack open-source application.

## Current implementation

- Existing n8n workflow remains the automation engine.
- `apps/web` is a React + Vite + TypeScript dashboard starter.
- `apps/api` is an Express + TypeScript API starter.
- `apps/api/prisma/schema.prisma` defines the first PostgreSQL data model.

## Architecture

```text
apps/
  web/        React dashboard
  api/        Express REST API + Prisma
workflows/    Sanitized n8n workflow exports
docs/         Existing workflow documentation
```

## Local development

Requirements: Node.js 20+, npm, PostgreSQL (local or hosted), and n8n for automation integration.

### API

```bash
cd apps/api
cp .env.example .env
npm install
npm run dev
```

The API listens on port 4000 by default. `GET /api/health` provides a health check.

### Web

In a second terminal:

```bash
cd apps/web
npm install
npm run dev
```

Open http://localhost:5173.

## Important implementation status

The dashboard uses sample post rows for layout demonstration. AI generation returns HTTP 501 until an AI provider adapter is configured. Authentication, account isolation, LinkedIn OAuth, durable scheduling, and analytics are not implemented yet. Do not treat this starter as production-ready.

## Security requirements

- Never commit `.env`, API keys, OAuth tokens, personal LinkedIn identifiers, Telegram chat IDs, or unredacted n8n exports.
- Keep provider credentials on the server.
- Add authentication and per-user authorization before exposing post or automation endpoints.
- Verify n8n webhook signatures or use a strong shared secret over HTTPS.
- Use an approval step before automatic public publishing.
- Apply rate limits, input validation, audit logs, and token encryption before public deployment.

## Suggested milestones

1. Complete API auth and user-scoped post CRUD.
2. Add Prisma migrations and integration tests.
3. Add an AI provider interface (OpenAI/Gemini or compatible provider).
4. Add n8n webhook trigger, execution callback, and idempotency.
5. Add approval and scheduling services.
6. Add LinkedIn OAuth and publishing after reviewing LinkedIn developer access requirements.
7. Add deployment manifests, observability, and security review.

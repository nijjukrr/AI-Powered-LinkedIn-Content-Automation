# Workflows Directory

This directory contains the n8n workflow export for **AI-Powered LinkedIn Content Automation**.

## Files

| File | Purpose | Tracked in Git? |
| :--- | :--- | :--- |
| [`linkedin_content_automation.json`](linkedin_content_automation.json) | Sanitized, import-ready n8n workflow JSON with all personal IDs and credential IDs replaced by placeholders (preserves original 15-node personal publishing pipeline). | Yes |
| [`webhook_ingress_verifier.json`](webhook_ingress_verifier.json) | Dedicated fail-closed n8n ingress security workflow. Verifies raw-body HMAC-SHA256 signatures, validates timestamps (< 300s), and enforces atomic PostgreSQL nonce deduplication before forwarding to downstream actions. | Yes |
| [`saas_content_generation.json`](saas_content_generation.json) | M3 SaaS single-post + single-image `PLATFORM_FREE` generation workflow (9 nodes, AI Gateway managed, no LinkedIn/Telegram publishing). Uses n8n **Crypto** credential for HMAC-SHA256 callback signing (no `$env` dependency). | Yes |
| `original_workflow.local.json` | Unmodified local reference export (contains local instance/account IDs). | **No** (excluded via `.gitignore`) |

## Sanitization Summary

Before publishing to GitHub, the following fields were replaced with placeholders in `linkedin_content_automation.json`:

- `LinkedIn` node -> `parameters.person`: replaced personal LinkedIn ID with `YOUR_LINKEDIN_PERSON_ID`
- `LinkedIn` node -> `credentials.linkedInOAuth2Api.id`: replaced internal credential ID with `YOUR_LINKEDIN_CREDENTIAL_ID`
- `Notify on Telegram` node -> `parameters.chatId`: replaced personal Telegram chat ID with `YOUR_TELEGRAM_CHAT_ID`
- `Notify on Telegram` node -> `webhookId`: replaced with `YOUR_TELEGRAM_WEBHOOK_ID`
- `Notify on Telegram` node -> `credentials.telegramApi.id`: replaced internal credential ID with `YOUR_TELEGRAM_CREDENTIAL_ID`
- `meta.instanceId` and top-level `id`: replaced with `YOUR_N8N_INSTANCE_ID` and `YOUR_WORKFLOW_ID`

## Importing into n8n

1. Open your n8n dashboard and create a new workflow.
2. Open the top-right menu (**⋮**) -> **Import from File...**.
3. Select `workflows/linkedin_content_automation.json`.
4. Re-bind your own OpenAI, Google Gemini, LinkedIn OAuth2, and Telegram credentials in the respective nodes.
5. Replace `YOUR_LINKEDIN_PERSON_ID` and `YOUR_TELEGRAM_CHAT_ID` with your own values.

## Importing `saas_content_generation.json` (M3 n8n Cloud)

1. Import `workflows/saas_content_generation.json` into n8n Cloud (**Import from File...**).
2. **Bind Incoming Header Auth:** In `Generation Webhook Trigger`, create/bind a **Header Auth** credential named `LinkedIn Studio Webhook Header Auth` with Header Name `x-webhook-token` and Value matching Express `N8N_WEBHOOK_SECRET` (>= 32 chars).
3. **Bind Outgoing HMAC Signing Credential:** In n8n Cloud **Credentials -> Add Credential -> Crypto**, paste the same `N8N_WEBHOOK_SECRET` into **Hmac Secret**, and bind it to `Sign Callback HMAC-SHA256` (`LinkedIn Studio HMAC Secret`). Standard n8n Cloud plans do not support `$env` variables, so this credential must be bound manually.
4. **Bind AI Gateway Credentials:** Verify/bind your n8n AI Gateway credentials on `OpenAI Chat Model` (`gpt-5.6-luna`) and `Gemini Image` (`models/gemini-3.1-flash-image`).
5. **Activate & Configure Express:** Activate the workflow, copy its **Production** webhook URL into `N8N_GENERATION_WEBHOOK_URL`, and set `PUBLIC_API_BASE_URL` in Express to a publicly reachable HTTPS URL so callbacks reach `/api/webhooks/n8n/callback`.

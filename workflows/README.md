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


## Existing personal workflow already hosted in n8n Cloud

If you already imported and activated your personal 15-node workflow in n8n Cloud, **do not import `linkedin_content_automation.json` again**. Keep the cloud workflow as the existing scheduled publisher. The sanitized repository export is a backup/reference copy; it intentionally has `active: false` and placeholder personal IDs/credential bindings. Your live cloud workflow is a separate instance and must be verified in the n8n UI.

The uploaded cloud export reviewed for this project contains a Schedule Trigger (06:00 and 16:00), topic generation, post copy, Gemini image generation, hashtag generation, LinkedIn publishing, and Telegram success/failure notifications. Its LinkedIn node is configured for PUBLIC visibility. Confirm the workflow timezone, next execution, successful recent execution, and LinkedIn OAuth connection in n8n Cloud before relying on it. A JSON export's `active` field is not proof that the live cloud workflow is currently active or has executed successfully.

## Separate M3 dashboard generation workflow

`saas_content_generation.json` is a different workflow for the dashboard's draft-generation path. It is not the same as the personal scheduled publisher and is not imported merely because the personal workflow is already in n8n Cloud. M3 requires Neon S3-compatible object storage and a publicly reachable HTTPS API callback before a live generation can complete. Keep it inactive until Header Auth, HMAC Crypto, AI Gateway credentials, S3 presigned upload, and callback reachability have all been configured and tested. This workflow creates a draft and image; it does not publish to LinkedIn.

Do not commit a raw personal n8n export to this public repository. Remove personal LinkedIn member IDs, Telegram chat IDs, credential IDs, workflow/instance identifiers, webhook URLs, and any credential values before sharing or committing an export. Credential values, access tokens, webhook secrets, and API keys must never be committed.

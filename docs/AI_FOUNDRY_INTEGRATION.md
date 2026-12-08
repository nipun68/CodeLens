# Azure AI Foundry Integration Architecture

## Overview

CodeLens integrates **Azure AI Foundry** strictly on the Express backend via [`server/services/aiService.js`](../server/services/aiService.js) and [`server/config/aiConfig.js`](../server/config/aiConfig.js). API keys and project endpoints are never exposed to the Vite/React frontend bundle.

```mermaid
flowchart LR
    UI["React Client (XYZ / AI Mentor)"] -->|POST /api/ai/*/chat| API["Express API + Session Auth"]
    API --> Quota["EntitlementService (Atomic Reservation)"]
    Quota -->|Reserved| AISvc["AIService (Sanitization, Token Cap, Retries, Timeout)"]
    AISvc -->|HTTPS api-key / Bearer| Foundry["Azure AI Foundry Deployment"]
    Foundry -->|Response + Usage| AISvc
    AISvc -->|Redact Secrets & Record Tokens| Quota
```

## Supported Endpoint Modes (`FOUNDRY_API_MODE`)

`resolveFoundryRequest()` in `server/services/aiService.js` supports:

- `auto` (default):
  - `.openai.azure.com` or `.cognitiveservices.azure.com` (without `/models`) -> `POST {endpoint}/openai/deployments/{deployment}/chat/completions?api-version={apiVersion}` (`api-key` header)
  - `/openai/v1` -> `POST {endpoint}/chat/completions` (`Authorization: Bearer` + `api-key`)
  - Azure AI Foundry Inference (`*.services.ai.azure.com`) -> `POST {endpoint}/models/chat/completions?api-version={apiVersion}` (`api-key` + `Authorization: Bearer`)
- Explicit overrides: `azure-inference`, `azure-openai`, `openai-compatible`.

### Reasoning & GPT-5 Series Parameter Adaptation

Deployments such as `gpt-5-mini`, `o1`, `o3`, and `o4` require `max_completion_tokens` instead of `max_tokens` and only support default `temperature` (`1`). `AIService` handles this automatically:
- Proactive detection for `^(o1|o3|o4|gpt-5)` deployment names and explicit env overrides (`FOUNDRY_TOKEN_PARAM`, `FOUNDRY_TEMPERATURE_MODE`).
- Automatic fallback & in-memory per-deployment capability caching when Azure returns HTTP `400` (`unsupported_parameter` / `unsupported_value`).

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AI_ENABLED` | `true` | Master feature flag (`false` returns HTTP 503 `AI_DISABLED`) |
| `FOUNDRY_PROJECT_ENDPOINT` | `""` | Azure AI Foundry / Cognitive Services / Azure OpenAI URL |
| `FOUNDRY_API_KEY` | `""` | Server-only API key (never expose to client) |
| `FOUNDRY_MODEL_DEPLOYMENT` | `""` | Selected Foundry model/deployment name |
| `FOUNDRY_API_VERSION` | `2024-05-01-preview` | API version query parameter |
| `FOUNDRY_API_MODE` | `auto` | Endpoint routing mode (`auto`, `azure-openai`, `azure-inference`, `openai-compatible`) |
| `FOUNDRY_TOKEN_PARAM` | `auto` | Token limit parameter (`auto`, `max_tokens`, `max_completion_tokens`) |
| `FOUNDRY_TEMPERATURE_MODE` | `auto` | Temperature parameter handling (`auto`, `omit`, `always`) |
| `FOUNDRY_REASONING_EFFORT` | `auto` | Reasoning effort for GPT-5 / o-series (`auto` defaults to `low` when adapted, or `minimal`/`low`/`medium`/`high`/`none`) |
| `AI_REQUEST_TIMEOUT_MS` | `25000` | `AbortController` timeout per upstream attempt |
| `AI_MAX_INPUT_TOKENS` | `4000` | Estimated prompt token cap (HTTP 400 if exceeded) |
| `AI_MAX_OUTPUT_TOKENS` | `1200` | Max completion tokens clamped on every request |
| `AI_MAX_RETRIES` | `2` | Bounded retries with exponential backoff on 429/502/503/504 |
| `AI_CONVERSATION_RETENTION_DAYS` | `90` | TTL retention for `AiConversation` records |
| `AI_COUNT_FAILED_USAGE` | `false` | When `false`, failed Foundry calls roll back reserved quota |
| `APPLICATIONINSIGHTS_ENABLED` | `true` | Enable/disable Application Insights telemetry SDK |
| `APPLICATIONINSIGHTS_CONNECTION_STRING` | `""` | Azure Application Insights connection string (server-only) |
| `APPINSIGHTS_ROLE_NAME` | `codelens-api` | Cloud role name reported to Application Insights |

## Resilience, Safety, Health Checks & Application Insights

- **Timeouts & Retries**: Bounded `AbortController` timeout + exponential backoff (`AI_RETRY_BASE_DELAY_MS`).
- **Prompt Injection Defense**: Neutralizes spoofed `<system>`/`<assistant>` tags and isolates user code inside `<user_source_code>` delimiters.
- **Secret Redaction**: `sanitizeAiOutput()` strips any accidental occurrences of server secrets (`FOUNDRY_API_KEY`, `JWT_SECRET`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `MONGODB_URI`, SMTP credentials, `APPLICATIONINSIGHTS_CONNECTION_STRING`) before returning responses.
- **Health Checks**: `GET /api/health` (safe diagnostics), `GET /api/ai/status`, and authenticated `GET /api/ai/health` (validates config, resolved API mode, in-memory aggregates, and Application Insights status without exposing secrets).
- **Application Insights & Structured Logs**: `server/services/telemetryService.js` initializes the official `applicationinsights` Node.js SDK when `APPLICATIONINSIGHTS_CONNECTION_STRING` is present, tracks custom events (`CodeLens.AI.Request`), dependencies (`AzureAIFoundry.<deployment>`), metrics (`ai_latency_ms`, `ai_tokens_total`, `ai_estimated_cost_usd`), and exceptions, and attaches a telemetry processor that scrubs secrets and never logs private prompts or source code.

## Azure Setup Steps

1. Create an Azure AI Foundry / Azure Cognitive Services resource & deploy a chat model (e.g., `codelens-chat-model`, `gpt-5-mini`, or `gpt-4o-mini`).
2. Copy the Endpoint URL, API Key, and Deployment Name into server `.env` (`FOUNDRY_PROJECT_ENDPOINT`, `FOUNDRY_API_KEY`, `FOUNDRY_MODEL_DEPLOYMENT`).
3. Create an **Application Insights** resource in Azure Portal, copy its **Connection String**, and set `APPLICATIONINSIGHTS_CONNECTION_STRING` on the server.
4. In production, store `FOUNDRY_API_KEY` and `APPLICATIONINSIGHTS_CONNECTION_STRING` in your secret manager (Azure Key Vault / Render Secret / GitHub Actions Secret).
5. Verify readiness via `GET /api/ai/health` (authenticated) or `GET /api/ai/status` (returns `configured: true` without exposing keys).

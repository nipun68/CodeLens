# CodeLens — Azure AI & RAG Manual Portal Actions

These actions require Azure Portal access or organization credentials that are unavailable from the local environment.

---

## 1. Provide Azure AI Search Credentials (Unblocks Checkpoints #5, #6, #7, #8, #9, #11, #12, #23)

1. Open **Azure Portal** (`https://portal.azure.com`).
2. Navigate to **Azure AI Search** -> **`codelens-knowledge-search`**.
3. Copy **Url** from **Overview** (for example `https://codelens-knowledge-search.search.windows.net`).
4. Go to **Settings -> Keys** and copy a **Query Key** (preferred read-only least privilege for production runtime) or Primary Admin Key (only if administering indexes).
5. Ensure these values are set in your backend environment (`.env` locally, and host secret store in deployment):
   - `RAG_ENABLED=true`
   - `AZURE_AI_SEARCH_ENDPOINT=https://codelens-knowledge-search.search.windows.net`
   - `AZURE_AI_SEARCH_API_KEY=<query-key>`
   - `AZURE_AI_SEARCH_INDEX=rag-1796711716008`
   - `AZURE_AI_SEARCH_SEMANTIC_CONFIG=rag-1796711716008-semantic-configuration`
6. Confirm the Search service tier supports **Semantic Ranker** under **Settings -> Semantic ranker** (`Free` or `Standard` plan enabled; CodeLens automatically falls back to hybrid if disabled).

### Recommended Production Authentication (Managed Identity)
If deploying CodeLens on Azure App Service / Container Apps:
1. Enable **System-assigned Managed Identity** on the backend host under **Identity**.
2. Assign **Search Index Data Reader** on `codelens-knowledge-search` under **Access control (IAM) -> Add role assignment**.
3. Assign **Cognitive Services OpenAI User** on `codelens-ai-resource` under **Access control (IAM) -> Add role assignment**.
4. Set `AZURE_AI_SEARCH_AUTH_MODE=managed_identity` and `AZURE_OPENAI_AUTH_MODE=managed_identity` in host config so static keys are unnecessary in cloud runtime.

---

## 2. Verify Content Filters & Prompt Shields in Azure AI Foundry Portal (Closes Checkpoints #3, #4, #18)

Live inference tests already verified active blocking on direct jailbreaks (`HTTP 400 content_filter`) and active filter annotations (`hate`, `self_harm`, `sexual`, `violence`, `protected_material_text`, `protected_material_code`, `jailbreak`, `indirect_attack`), but the Portal configuration cannot be read via the inference API key alone.

1. Open **Azure AI Foundry** (`https://ai.azure.com`) and select project **`codelens-ai`** under **`codelens-ai-resource`**.
2. Navigate to **Safety + security -> Content filters** (or **Guardrails + controls**).
3. Verify **`CodeLens-Production-Safety-Filter`** exists and confirm severity thresholds for **Input** and **Output**:
   - **Hate / Violence / Self-harm / Sexual:** `Medium` or `Low` (blocking `Medium`+ / `High`).
   - **Prompt Shields — User prompt (Direct attack):** `Enabled` (`Annotate and block`).
   - **Prompt Shields — Documents (Indirect attack):** `Enabled` (`Annotate and block`) so malicious instructions in retrieved chunks are blocked before completion.
   - **Protected material (Text & Code):** Enable as needed for copyright/code filtering (currently active on live inference responses as `detected: false, filtered: false`).
   - **PII Detection (optional Checkpoint #18 hardening):** Enable if Foundry-side NER entity blocking/masking beyond CodeLens backend card/SSN/private-key/secret scrubbing is desired.
4. Navigate to **Models + endpoints -> `codelens-chat-model` -> Edit deployment** and confirm **`CodeLens-Production-Safety-Filter`** is bound as the active content filter policy.

---

## 3. Optional Application Insights Live Ingestion Check (Already Connected)

1. Open **Azure Portal -> Application Insights** (the resource matching `APPLICATIONINSIGHTS_CONNECTION_STRING`).
2. Go to **Investigate -> Transaction search** (allow 2–5 minutes telemetry ingestion delay).
3. Filter by **`cloudRoleName == "codelens-api"`** to inspect `CodeLens.AI.Request`, `CodeLens.RAG.*`, and `CodeLens.Audit.*` custom events.

---

## 4. Exact Verification Commands After Adding Search Credentials

Run these in order from the repository root once `AZURE_AI_SEARCH_ENDPOINT` and `AZURE_AI_SEARCH_API_KEY` are added to `.env`:

```powershell
# 1. Read-only audit of all 32 Search chunks (titles, parent_ids, chunk_ids, token sizes, duplicates)
node scripts/audit-rag-index.js

# 2. Run live RAG evaluation against rag-1796711716008 and generate docs/evaluation/live-rag-eval-results.json
node scripts/evaluate-rag.js --live

# 3. Re-run full SaaS backend suite sequentially
node --test --test-concurrency=1 tests/azure-ai.test.js tests/ai-quotas.test.js tests/rag.test.js tests/rag-search-modes-audit.test.js tests/payport-billing.test.js tests/invoices.test.js
```

# CodeLens — Mandatory AI/RAG Production Readiness Checklist

**Last Verified:** 2026-12-08  
**Final Readiness Gate:** **NOT READY FOR UNRESTRICTED PRODUCTION LAUNCH (External Azure Search Credentials & Foundry Portal Gates Remain Blocked)**

## Status Definitions
- `[ ]` Not Started
- `[~]` In Progress
- `[x]` Completed
- `[!]` Blocked

---

## Master Implementation & Verification Checklist

| # | Checklist item | Priority | Where | Status | Evidence | Remaining action |
|---:|---|---|---|---|---|---|
| 1 | Model deployment | Critical | Foundry | `[x]` | Live `codelens-chat-model` (`gpt-5-mini-2025-08-07`) probe succeeded (`1562ms`, `azure-openai`) + `tests/azure-ai.test.js` | None |
| 2 | Model parameters | High | Backend / model request | `[x]` | `aiConfig.js` & `aiService.js` support `AI_XYZ_TEMPERATURE`, `AI_MENTOR_TEMPERATURE`, `AI_TOP_P`, `AI_MAX_OUTPUT_TOKENS`, auto capability adaptation (`tests/azure-ai.test.js`, `tests/rag.test.js`) | None |
| 3 | Content filters | Critical | Foundry | `[!]` | Code handling (`AI_CONTENT_FILTERED` HTTP `400` on `content_filter`/`prompt_filter_results`) tested in `tests/rag.test.js` | Verify `CodeLens-Production-Safety-Filter` portal thresholds & deployment binding in Azure AI Foundry |
| 4 | Prompt Shields | Critical | Foundry / safety pipeline | `[!]` | Backend injection sanitizer verified (`injectionDefenseRate: 1` in `scripts/evaluate-rag.js` & `tests/rag.test.js`) | Verify Azure Foundry Prompt Shields portal enablement & block/annotation behavior |
| 5 | RAG | Critical | Azure AI Search + backend | `[!]` | Shared `server/services/rag/*` pipeline wired into XYZ, Mentor, & `/api/rag/search`; `6/6` in `tests/rag.test.js` | Add `AZURE_AI_SEARCH_ENDPOINT` + key/MI to `.env` and test live retrieval on `rag-1796711716008` |
| 6 | Embeddings | High | Foundry deployment + Search | `[~]` | Live `text-embedding-3-small` probe returned `1536` dims (`940ms`); dimension guard tested in `tests/rag.test.js` | Verify live round-trip against index `text_vector` field once Search credentials are set |
| 7 | Hybrid search | High | Azure AI Search | `[~]` | Hybrid keyword + `vectorQueries` implemented & tested offline (`tests/rag.test.js`) | Run live hybrid vs vector comparison on `rag-1796711716008` |
| 8 | Semantic ranking | High | Azure AI Search | `[~]` | Configured `rag-1796711716008-semantic-configuration` + HTTP `400` hybrid fallback verified (`tests/rag.test.js`) | Verify live semantic ranker on `rag-1796711716008` |
| 9 | Document chunking | High | RAG pipeline | `[!]` | Deduplication, `title`/`chunk_id`/`parent_id` preservation & token cap (`buildCompactRagContext`) verified | Inspect actual chunk sizes/overlap & code-block integrity across the `32` live Search records |
| 10 | Citation validation | High | Backend | `[x]` | `extractPublicCitations` + `validateAnswerCitations` reject fabricated citations (`tests/rag.test.js`) & display in `XyzHelpWidget.jsx` / `AiMentor.jsx` | None |
| 11 | Groundedness evaluation | Critical | Foundry evaluation | `[!]` | Offline harness (`scripts/evaluate-rag.js` -> `docs/evaluation/rag-eval-results.json`: `8/8`) validates groundedness | Run `node scripts/evaluate-rag.js --live` & Azure Foundry cloud Groundedness eval with Search credentials |
| 12 | Relevance evaluation | High | Foundry evaluation | `[!]` | Offline dataset hit rate `1.0` verified in `scripts/evaluate-rag.js` | Measure live top-K relevance & tune `RAG_SCORE_THRESHOLD` on `rag-1796711716008` |
| 13 | Conversation memory | High | Backend / MongoDB | `[x]` | `AiConversation` enforces `accountId`, separate `xyz` vs `mentor`, 90d TTL, `404` cross-user isolation (`tests/ai-quotas.test.js`) | None |
| 14 | Context management | High | Backend | `[x]` | History slice (`8`/`10`), chunk dedup, `RAG_MAX_CONTEXT_TOKENS`, isolated `<retrieved_documentation>` vs `<workspace_context>` (`tests/rag.test.js`) | None |
| 15 | Token management | Critical | Backend | `[x]` | Input (`AI_MAX_INPUT_TOKENS=4000`), output (`AI_MAX_OUTPUT_TOKENS`), RAG cap (`1600`), & usage telemetry verified (`tests/azure-ai.test.js`) | None |
| 16 | Rate limiting | Critical | Backend | `[x]` | Global `apiLimiter` (`160/min`) + per-user (`accountId \|\| ipKeyGenerator`) `aiRateLimiter` (`30/min`) & `ragRateLimiter` (`40/min`) in `aiRoutes.js` | None |
| 17 | Subscription quota | Critical | Backend | `[x]` | Shared atomic quota across XYZ + Mentor (`AI_FREE_QUOTA=2`, `AI_PRO_QUOTA=200`), provider failure refund, idempotency (`tests/ai-quotas.test.js`, `tests/rag.test.js`) | None |
| 18 | PII protection | High | Content Safety / backend | `[~]` | `redactSensitivePii` masks cards/SSNs/private keys & telemetry scrubs keys/prompts (`tests/rag.test.js`) | Verify Azure Content Safety PII filters in Foundry portal if stricter entity masking is needed |
| 19 | Tenant isolation | Critical | Backend / Search | `[x]` | `requireAuth` + `accountId` ownership checks reject foreign sessions/conversations/orders (`401`/`404` in `tests/rag.test.js`) | Add Search OData filter if tenant-private docs are ever indexed later |
| 20 | Tool calling security | Critical | Backend | `[x]` | Zero `tools`/`functions` sent to model (`capturedReqBody.tools === undefined`); `extractCompletionText` flags/ignores `tool_calls` safely (`tests/rag.test.js`) | None |
| 21 | Retry / fallback | High | Backend | `[x]` | Bounded retries (`429/502/503/504`), parameter adaptation, semantic->hybrid fallback, non-deceptive `XYZ_KNOWLEDGE_DOCS` fallback (`tests/rag.test.js`) | None |
| 22 | Application Insights | Critical | Azure Monitor | `[~]` | `telemetryService.js` implements `CodeLens.AI.Request`, `CodeLens.RAG.*`, `CodeLens.Audit.*` with secret/PII scrubbing (`tests/azure-ai.test.js`, `tests/rag.test.js`) | Verify live Azure Monitor ingestion stream with `npm start` under active traffic |
| 23 | Evaluation datasets | Critical | Foundry | `[~]` | Created `tests/fixtures/rag-eval-dataset.json` (Python, Java, C++, JS, Platform, Unanswerable, Direct/Indirect Injection) & `scripts/evaluate-rag.js` (`8/8` offline pass) | Run `node scripts/evaluate-rag.js --live` against `rag-1796711716008` |
| 24 | Audit logging | High | Backend / Azure Monitor | `[x]` | Structured JSON logs (`ai_request`, `RAG_*`, `security_audit`) with `requestId` correlation and secret/PII scrubbing | None |

---

## Final Production Readiness Gate

- [ ] All Critical checklist items verified *(Blocked on live #3 Content Filter, #4 Prompt Shields, #5 Azure AI Search connectivity, #11/#23 Foundry/live eval, #22 live App Insights stream check)*
- [x] High checklist items implemented in backend codebase with documented Azure portal/live dependencies
- [x] XYZ AI Assistant tested end to end (contract-verified RAG + live `codelens-chat-model` & `text-embedding-3-small` verified separately)
- [x] AI Mentor tested end to end (contract-verified RAG + static/executed separation)
- [ ] Live Azure AI Search retrieval on `rag-1796711716008` verified (`AZURE_AI_SEARCH_ENDPOINT` + key missing in `.env`)
- [x] Safety, content-filter error mapping, tool-call guard, PII & prompt-injection backend tests passed (`tests/rag.test.js`)
- [x] Authentication and tenant isolation tests passed (`tests/rag.test.js`, `tests/ai-quotas.test.js`, `tests/payport-billing.test.js`)
- [x] Subscription and rate-limit tests passed (`tests/ai-quotas.test.js`)
- [~] Application Insights telemetry verified in code & unit tests (`tests/azure-ai.test.js`); live ingestion stream pending `npm start` traffic check
- [x] Regression tests passed (`npm run test:saas`: `28/28`)
- [x] Deployment configuration documented (`.env.example`, `docs/AZURE_AI_SEARCH_RAG.md`)

# CodeLens — Azure AI Search RAG Integration

CodeLens connects **XYZ Website Help Bot** (`#xyz`) and **CodeLens AI Mentor** (`#mentor`) to a shared backend RAG retrieval pipeline backed by **Azure AI Search** (`rag-1796711716008`) and **Azure OpenAI Embeddings** (`text-embedding-3-small`, 1536 dimensions).

---

## 1. Architecture Flow

```
User -> React Frontend -> Express API (/api/ai/xyz/chat, /api/ai/mentor/chat, /api/rag/search)
  -> Session Auth + Entitlement & Shared Atomic Quota Check
  -> Shared RAG Service (server/services/rag/*)
       1. Query Normalization & LRU Embedding Cache (text-embedding-3-small, 1536 dims)
       2. Hybrid Vector + Keyword (+ Optional Semantic) Search on rag-1796711716008
       3. Deduplication, Optional Score Threshold & Prompt-Injection Sanitization
       4. Compact <retrieved_documentation> Context + Deduplicated Citations
  -> Azure AI Foundry Chat Deployment (codelens-chat-model)
  -> Sanitized Response + Citations -> MongoDB AiConversation -> Frontend
```

---

## 2. Azure Resources & Schema Used (No Index Recreation)

- **Search Index**: `rag-1796711716008`
- **Fields**: `text_vector` (HNSW / Cosine, 1536 dims), `chunk`, `title`, `chunk_id`, `parent_id`
- **Semantic Configuration**: `rag-1796711716008-semantic-configuration` (with automatic hybrid fallback if semantic ranker is unavailable on the active tier)
- **Vector Profile**: `rag-1796711716008-aiFoundryCatalog-text-profile`
- **Authentication**: Supports `api-key` (`AZURE_AI_SEARCH_API_KEY`) or Azure Managed Identity (`AZURE_AI_SEARCH_USE_MANAGED_IDENTITY=true` / `IDENTITY_ENDPOINT` / IMDS). All credentials stay strictly on the Express backend.

---

## 3. Endpoints

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/rag/status` | Public (non-secret) | Reports RAG enabled/configured flags, auth mode, index name, and parameter diagnostics |
| `GET /api/rag/health` | Authenticated (`requireAuth`) | Probes configured Azure AI Search index reachability cleanly |
| `POST /api/rag/search` | Authenticated + rate limited | Direct hybrid vector/keyword search returning formatted chunks and citations |
| `POST /api/ai/xyz/chat` | Authenticated + quota | XYZ Help Bot using RAG (with local `XYZ_KNOWLEDGE_DOCS` fallback if RAG disabled/empty) |
| `POST /api/ai/mentor/chat` | Authenticated + quota | AI Mentor blending workspace code context + RAG docs (never fabricating runtime output) |

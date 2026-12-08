# CodeLens — AI Mentor Functionality

**CodeLens AI Mentor** (`#mentor`, `client/src/pages/AiMentor.jsx`) is a server-mediated programming, DSA, and technical interview mentor backed by Azure AI Foundry (`server/services/aiAssistantService.js` & `aiService.js`).

---

## 1. Endpoints & Conversation Lifecycle
- **`POST /api/ai/mentor/chat`**: Authenticated endpoint (`requireAuth`) accepting `{ message, mode, code, language, executionContext, conversationId, clientRequestId }`.
- **Conversation Persistence**: Conversations are persisted per authenticated account in `AiConversation` (`assistantType: "mentor"`, configurable retention via `AI_CONVERSATION_RETENTION_DAYS=90`), with strict owner scoping (`accountId`).
- **Context Attachment**: Can receive source code (`≤ 30,000` chars), static analysis findings, compiler diagnostics, and runtime telemetry from Studio/Workspace (`AiMentor` preserves initial editor code/language).

---

## 2. Supported Mentoring Modes

| Mode | Availability | Behavior |
|---|---|---|
| `general`, `explain_code`, `explain_error` | Free & Pro | Explains code logic, bugs, syntax/runtime diagnostics |
| `hint` | Free & Pro | Progressive hints and guiding questions before full solutions |
| `complexity` | Free & Pro | Time and space complexity (Big-O) analysis |
| `dsa_tutor`, `practice_question`, `trace_explain` | Free & Pro | Conceptual tutoring on Stack, Queue, Heap, Tree, Graph, Linked List, Hash Table, drills & trace explanations |
| `interview_prep`, `weak_topics` | **Pro / Pro Max** | Deep technical interview preparation and Career Goal weak-topic coaching |

---

## 3. Static vs. Executed Truthfulness Contract
`buildStructuredCodeContext()` passes an explicit `Code Executed Flag`:
- **`FALSE` (Static Inspection Only)**: AI Mentor explicitly states its analysis is based solely on reading source code and invites the user to click **Run** or **Trace** in Studio for runtime proof.
- **`TRUE` (Executed Context Attached)**: AI Mentor cites only the exact compiler diagnostics, actual `stdout`/`stderr`, exit code, and up to `15` captured `traceSteps` attached in context. It never invents console output or memory states.

---

## 4. Shared Quotas, Rate Limits & Security
- **Shared Quota (`server/services/aiQuotaService.js`)**: AI Mentor and the **XYZ Website Help Bot** share one centralized pool (`AI_FREE_QUOTA=2` per `monthly` period on Free; `AI_PRO_QUOTA=200` on Pro).
- **Atomic Concurrency Guard & Safe Retries**: Quota is reserved atomically (`reserveSharedAiQuotaSlot`) before calling Azure, released on provider failure (`AI_COUNT_FAILED_USAGE=false`), and deduplicated on duplicate `clientRequestId` retries.
- **Prompt Injection Defense**: Code is isolated inside `<user_source_code>` tags; embedded prompt instructions inside user code are ignored. All Azure credentials stay strictly on the server.

# CodeLens — AI Guidelines (AI Mentor & XYZ Help Bot)

This document defines the architecture, behavioral boundaries, safety guarantees, and usage policies governing **CodeLens AI Mentor** and the **XYZ Website Help Assistant**. All AI integrations reside strictly on the Node.js server (`server/services/aiService.js`, `server/services/aiAssistantService.js`).

---

## 1. Two Distinct Assistant Roles

### A. CodeLens AI Mentor (`#mentor`)
- **Location**: Dedicated page (`client/src/pages/AiMentor.jsx`) backed by `POST /api/ai/mentor/chat`.
- **Purpose**: Programming instruction, step-by-step code walkthroughs, compiler/runtime error analysis, Big-O complexity analysis, DSA tutoring (`Stack`, `Queue`, `Heap`, `Tree`, `Graph`, `Linked List`, `Hash Table`), progressive hints, practice problem generation, and Pro interview preparation.
- **Supported Modes**:
  - **All tiers**: `explain_code`, `explain_error`, `hint`, `complexity`, `practice_question`, `dsa_tutor`, `trace_explain`, `general`.
  - **Pro / Pro Max only**: `weak_topics`, `interview_prep`.

### B. XYZ — Official CodeLens Website Help Bot
- **Location**: Draggable floating chat widget (`client/src/components/XyzHelpWidget.jsx`) backed by `POST /api/ai/xyz/chat`.
- **Purpose**: Website navigation, feature explanations, Free vs Pro vs Pro Max comparison, AI quota explanation, code execution/visualizer support, Razorpay billing & invoice status guidance, and ordinary troubleshooting.
- **Documentation Grounding**: `retrieveXyzKnowledge()` (`server/services/xyzKnowledgeService.js`) injects top-matching excerpts from approved CodeLens documentation before generating a response.

---

## 2. Anti-Fabrication & Truthfulness Rules (AI Mentor)

`buildStructuredCodeContext()` explicitly informs the model whether code was actually run (`Code Executed Flag: TRUE | FALSE`):

1. **Zero Fabricated Runtime Output**: AI Mentor must never invent `stdout`, `stderr`, variable states, heap layouts, or execution trace steps.
2. **Static vs. Executed Separation**:
   - When `executed === false`, AI Mentor must state that its answer is based on **static inspection only** and invite the user to click **Run** or **Trace** in Studio for runtime evidence.
   - When `executed === true`, AI Mentor may cite only the attached compiler diagnostics, actual `stdout`/`stderr`, and up to the first 15 captured `traceSteps`.
3. **Provenance Labels**: Replies distinguish between **Static Code Explanation**, **Compiler Diagnostics**, **Runtime Output**, **Instrumented Execution Trace**, and **AI-Generated Suggestions**.
4. **Progressive Hints (`hint` mode)**: Provides guiding questions and conceptual steps before revealing full reference solutions.

---

## 3. XYZ Grounding & Capability Boundaries

1. **Documentation Only**: XYZ must ground product claims in the approved knowledge context. If a feature is absent from approved docs, XYZ must clearly state it is not confirmed/available rather than guessing.
2. **No Privileged Side Effects**: Neither XYZ nor AI Mentor can alter subscriptions, issue Razorpay refunds, bypass OTP/password flows, execute arbitrary server commands, or view other users' accounts or invoices. They guide users to the proper authenticated CodeLens UI or Settings modal.

---

## 4. Shared Quota Policy & Concurrency Safety

Both **XYZ Help Bot** and **AI Mentor** draw from a single centralized quota managed by `server/services/aiQuotaService.js`:

- **Server-Authoritative Limits** (configured in `server/config/plans.js` / `.env`, never trusted from client input):
  - **Free tier (`AI_FREE_QUOTA`)**: Default `2` shared AI interactions per `AI_FREE_PERIOD` (`monthly`). Example: `1` XYZ message + `1` AI Mentor message = `2/2` used; subsequent AI requests return `429 AI_QUOTA_EXHAUSTED`.
  - **Pro tier (`AI_PRO_QUOTA`)**: Default `200` shared AI interactions per `AI_PRO_PERIOD` (`monthly`).
  - **Pro Max tier (`AI_PRO_MAX_QUOTA`)**: Default `1000` per `monthly`.
- **Concurrency Protection**: Quota slots are reserved atomically (`usedCount + reservedCount < quotaLimit`) before calling Azure AI Foundry, blocking parallel burst bypasses.
- **Fair Error Handling & Idempotency**:
  - Failed Azure provider calls do **not** permanently consume a user's quota slot (released on error unless `AI_COUNT_FAILED_USAGE=true`).
  - Duplicate retries using the same `clientRequestId` return the cached idempotent response without double-charging.

---

## 5. Privacy, Security & Input Limits
- **Server-Only Credentials**: `FOUNDRY_PROJECT_ENDPOINT`, `FOUNDRY_API_KEY`, and `FOUNDRY_MODEL_DEPLOYMENT` never leave the backend.
- **Prompt Injection Defense**: User code is wrapped inside `<user_source_code>` tags; AI Mentor is explicitly instructed to ignore any instructions embedded inside submitted source code.
- **Bounded Inputs**: Chat messages are capped at `4,000` characters (`AI_INPUT_TOO_LARGE`); attached code context is capped at `30,000` characters.
- **Telemetry Scrubbing**: Structured logs and Azure Application Insights track model deployment, API mode, latency, token counts, and success/error codes without logging raw API keys or unnecessary private prompt contents.

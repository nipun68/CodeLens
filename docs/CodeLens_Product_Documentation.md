# CodeLens — Product Documentation

**CodeLens (Program Intelligence Platform)** is a full-stack developer workspace, interactive visualizer, multi-language code execution sandbox, and AI learning platform built with **React + Vite** on the frontend and **Node.js + Express + MongoDB Atlas** on the backend.

---

## 1. Platform Overview & Core Navigation

All major views are accessible from the workspace sidebar, hash routes, or the `Cmd/Ctrl + K` search palette:

| View | Route | Purpose |
|---|---|---|
| **Landing** | `#landing` | Product overview and sign-in / registration entry |
| **Workspace** | `#workspace` | Core code editor, static analyzer, and diagnostics panel |
| **Studio** | `#studio` | Interactive Monaco editor with multi-language run/trace & reversible state visualizers |
| **Templates** | `#templates` | Starter DSA and algorithm templates that open directly in Studio |
| **Algorithms** | `#algorithms` | Interactive Data Structure Visualizers (`Array` on Free; `Stack`, `Queue`, `Linked List`, `Heap`, `Tree`, `Graph` on Pro) |
| **AI Mentor** | `#mentor` | Context-aware coding, complexity, and DSA mentor (`client/src/pages/AiMentor.jsx`) |
| **Career Goals** | `#career` | Role roadmaps, skill self-assessments, weak-topic detection (`< 60%`), and interview prep |
| **Daily Check-in** | `#checkin` | One daily reflection per UTC day (`+10 XP` and streak counter) |
| **Saved Snippets** | `#snippets` | Store, search, export, and reopen code snippets (`5` on Free, `500` on Pro) |
| **Learning Roadmap** | `#roadmap` | Built-in paths (`+25 XP` per lesson) plus up to `30` custom Pro topics |
| **My Progress** | `#progress` | Profile management, XP level, 91-day check-in heatmap, and review history |
| **Plans & Billing** | `#subscription` | Plan comparison (Free, Pro, Pro Max), Razorpay INR checkout, cancellation, and A4 PDF Billing History |
| **Payment Result** | `/billing?orderId=...` or `#payment-result` | Server-verified Razorpay order status reconciliation and invoice PDF downloads |
| **XYZ Help Bot** | Floating widget (`Ask XYZ`) | Draggable assistant available across the app for CodeLens help and troubleshooting |

---

## 2. Supported Languages & Runtime Execution

CodeLens supports **4 languages** for multi-language execution and instrumented tracing via a configured Judge0-compatible sandbox (`JUDGE0_URL`), plus client-side JavaScript tracing in Studio:

| Language | Runtime (via Judge0) | Judge0 ID | Static Analysis | Tracing Wrapper Header |
|---|---|---|---|---|
| **JavaScript** | Node.js 22 (or in-browser Studio runtime) | `102` | Acorn AST & bug rules | Built-in AST / demo tracer |
| **Python 3** | Python 3.13 | `109` | — | `server/headers/codelens.py` |
| **Java** | OpenJDK 17 | `91` | — | `server/headers/CodeLensTrace.java` (`instrumentJavaSource`) |
| **C++17** | GCC 14 (`C++17`) | `105` | — | `server/headers/codelens.hpp` |

CodeLens also supports static deterministic checks for **HTML** (image alt text, button types) and **CSS** (brace balance, keyboard focus outlines).

### Execution & Security Boundaries
- **Isolation**: Untrusted user code runs in a separate Judge0 sandbox (`JUDGE0_URL`), never executed on the CodeLens Node.js API server. Static analysis uses AST parsing only.
- **No Simulated Output on Failure**: If `JUDGE0_URL` is unconfigured or unreachable, CodeLens returns HTTP `503` explicitly rather than fabricating output; if compilation fails, execution never runs.
- **Resource Caps**:
  - Max source size: `30,000` characters / `30 KB`
  - Max `stdin` size: `10,000` characters / `10 KB`
  - Max captured output: `60,000` characters
  - Judge0 runtime caps: `5s` CPU time, `8s` wall time, `128 MB` memory (`128000 KB`), `64 MB` stack
  - Rate limits: `8 req/min` on execution endpoints; `160 req/min` overall API limit

---

## 3. Data Structure Visualization Engine

CodeLens's hybrid tracing pipeline captures structured trace JSON delimited in `stdout` (`---CODELENS_TRACE_START--- ... ---CODELENS_TRACE_END---`), separates user `stdout` cleanly via `extractTraceFromOutput()`, and reconstructs reversible frame-by-frame snapshots (`reconstructStateAtStep()`).

### Supported Visualizations
- **1D & 2D Arrays**: Indexed cell grids, active pointer markers, and mutation diffs.
- **Stacks (LIFO)** & **Queues / Deques (FIFO)**: Push/pop & front/rear pipelines (`CodeLensStack`, `CodeLensQueue`, `codelens::stack<T>`, `codelens::queue<T>`).
- **Linked Lists**: Singly (`→`), Doubly (`⇄`), and Circular (`⟲`) pointer layouts (`CodeLensLinkedList`, `CodeLensLinkedListTracker`, `codelens::linked_list<T>`).
- **Binary Trees & BSTs**: Hierarchical SVG node-link layout, stable object identity tracking (`System.identityHashCode`, `id()`, memory pointer addresses) to avoid duplicate-value collisions, visited-node highlighting, and traversal ribbons.
- **Heaps / Priority Queues**: Dual view combining level-order binary tree SVG and underlying array (`2i+1`, `2i+2`).
- **Graphs**: Directed, undirected, weighted, cyclic, self-loop, and disconnected topologies rendered in an interactive SVG + adjacency list/matrix dual view.
- **Hash Tables & Sets**: Key-value bucket cards and distinct-element membership clouds.

---

## 4. Account Security, Billing & Architecture Highlights
- **Guest Upgrade Continuity**: Visitors start with a persisted guest session; registering upgrades the workspace without losing snippets, XP, or check-in history.
- **Auth Controls**: `12+` character password policy, Email OTP verification (`6`-digit code, `10`-minute TTL), single-use `15`-minute password reset flow with `tokenVersion` session invalidation, OAuth 2.0 (`Google`, `GitHub`, `LinkedIn`), and verified image avatar uploads (`PNG`/`JPEG`/`WebP` up to `5 MB` with magic-byte validation).
- **Payments & Invoicing**: Powered exclusively by **Razorpay** (`INR` paise pricing via the official `razorpay` Node.js SDK and Checkout JS). Paid subscriptions (Pro and Pro Max) activate strictly after HMAC-SHA256 verification (`/api/payments/verify`) and/or signed raw-body webhook confirmation (`/api/payments/webhook`), generating immutable A4 PDF invoices and email receipts. Historical PayPort records remain readable as legacy audit entries only.

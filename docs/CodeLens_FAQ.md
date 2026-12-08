# CodeLens — Frequently Asked Questions (FAQ)

## General & Workspace

### What is CodeLens?
CodeLens is a full-stack programming intelligence and learning platform featuring a code editor, static analyzer (JavaScript, HTML, CSS), multi-language execution sandbox (Python 3, Java, C++17, JavaScript), interactive DSA visualizers, Career Goal Mode, and two AI assistants (**XYZ** and **CodeLens AI Mentor**).

### Do I lose my saved work if I start as a guest and register later?
No. Visitors receive a server-persisted guest workspace. When you register an email account in the same session, CodeLens upgrades your guest account cleanly so your saved snippets, check-in streaks, XP, and learning roadmap progress carry over.

### Which keyboard shortcuts are built in?
Press **`Cmd + K`** (macOS) or **`Ctrl + K`** (Windows/Linux) anywhere in the app shell to open the quick search and navigation modal.

---

## Code Execution & Visualizers

### Which programming languages can I run and visualize?
CodeLens supports **JavaScript (Node.js 22 / browser)**, **Python 3 (3.13)**, **Java (OpenJDK 17)**, and **C++17 (GCC 14)**. Static code analysis runs on **JavaScript**, **HTML**, and **CSS**.

### Why do I need an external execution engine for Python, Java, or C++?
For security, CodeLens never runs untrusted user code directly on its Node.js backend. JavaScript can run directly in-browser inside Studio, while Python, Java, and C++ require a configured Judge0-compatible sandbox (`JUDGE0_URL`). If `JUDGE0_URL` is not configured, CodeLens returns an explicit `503` service error instead of faking output.

### Why did the visualizer say "No execution trace" when my code has a syntax error?
If code fails to compile or throws a syntax error before instrumentation emits trace events, CodeLens stops cleanly and displays compiler diagnostics without generating simulated trace frames.

---

## AI Assistants & Shared Quota

### What is the difference between XYZ and CodeLens AI Mentor?
- **XYZ Help Bot** (floating draggable widget) answers questions about CodeLens features, navigation, billing, Razorpay payment statuses, and troubleshooting, grounded in approved documentation.
- **CodeLens AI Mentor** (`#mentor`) helps with your code, compiler/runtime errors, Big-O complexity, DSA concepts, progressive hints, and interview preparation.

### How does the AI quota work?
XYZ Help Bot and AI Mentor share one centralized quota pool configured on the server:
- **Free plan**: `2` shared AI interactions per configured reset period (default: `monthly`). For example, `1` message to XYZ + `1` message to AI Mentor = `2/2` consumed.
- **Pro plan**: `200` shared AI interactions per month (configurable).
- Failed Azure AI provider requests do **not** consume your quota (unless `AI_COUNT_FAILED_USAGE=true` is explicitly set).

### Does AI Mentor execute my code when I ask about it?
No—unless you have clicked **Run** or **Trace** and runtime telemetry is attached (`Code Executed Flag: TRUE`). When code is inspected statically without execution, AI Mentor explicitly states that it is using static inspection only and never fabricates runtime `stdout`, variable values, or trace steps.

---

## Accounts, Plans, Razorpay Billing & Invoices

### What are the password and verification requirements for registration?
Passwords must be at least **12 characters** long and avoid common weak passwords. New email registrations receive a **6-digit verification OTP** valid for **10 minutes**.

### When does CodeLens Pro or Pro Max activate after a Razorpay checkout?
CodeLens **never** unlocks paid plans from client state alone. Pro and Pro Max activate **only** after CodeLens verifies the Razorpay Checkout HMAC-SHA256 signature and confirms payment capture (`POST /api/payments/verify`) or verifies an authoritative **Razorpay webhook** (`POST /api/payments/webhook` — `payment.captured` / `order.paid`).

### Where can I download my invoice PDFs?
Open **Plans & billing (`#subscription`) → Billing History (`Invoices & receipts`)**, or check your Payment Result page (`/billing?orderId=...`) after confirmation. Only the owning authenticated user can view or download an invoice PDF.

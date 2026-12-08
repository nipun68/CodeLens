# CodeLens — Frequently Asked Questions (FAQ)

## Workspace, Accounts & Navigation

### How do guest workspaces work if I create an account later?
First-time visitors get a server-persisted guest account automatically. Registering an email account (`12+` character password + `6`-digit Email OTP valid for `10` minutes) upgrades that existing account so your saved snippets, XP, daily check-in streaks, and learning progress stay intact.

### Does CodeLens support social sign-in (OAuth)?
Yes, when configured by the deployment owner via environment variables (`GOOGLE_*`, `GITHUB_*`, `LINKEDIN_*`). Password reset uses a single-use `15`-minute recovery code/token that invalidates older JWT sessions (`tokenVersion`).

### Can I move the XYZ Help Bot?
Yes. Both the closed floating XYZ launcher and the open chat panel header are draggable anywhere inside the viewport (`client/src/components/XyzHelpWidget.jsx`).

---

## Execution, Static Analysis & Visualizers

### Which languages can I execute and trace?
**JavaScript**, **Python 3**, **Java (OpenJDK 17)**, and **C++17 (GCC 14)** via `JUDGE0_URL` (plus in-browser JavaScript tracing). Static analysis also supports **HTML** and **CSS**.

### Why did code execution return HTTP `503`?
Python, Java, and C++ require an external Judge0-compatible service (`JUDGE0_URL`) so untrusted user code never executes on the CodeLens API server. If `JUDGE0_URL` is unset or unreachable, CodeLens reports `503`/`502` instead of faking output.

### Why are some visualizers locked on the Free plan?
The **Array** visualizer is included on Free. **Stack**, **Queue**, **Linked List**, **Heap**, **Tree**, and **Graph** visualizers under **Algorithms (`#algorithms`)** unlock with **CodeLens Pro**.

---

## AI Mentor & XYZ Quotas

### Why did I hit the AI limit after only 2 messages?
Free accounts receive `2` shared AI interactions per configured period (`AI_FREE_QUOTA=2`, `AI_FREE_PERIOD=monthly`) shared across **both** XYZ Help Bot and CodeLens AI Mentor. Failed Azure AI provider errors do not count against your successful quota.

---

## Billing, Razorpay & Invoices

### Why does Razorpay use INR currency?
CodeLens prices monthly plans on the server in **INR** paise (`convertRupeesToPaise`: Free = `₹0`, Pro = `₹199/month` -> `19900` paise, Pro Max = `₹499/month` -> `49900` paise).

### How does CodeLens verify Razorpay payments?
Never via client-side state alone. Subscriptions unlock strictly after server-side HMAC-SHA256 signature verification and Razorpay payment capture check (`POST /api/payments/verify`) or signed raw-body webhook confirmation (`POST /api/payments/webhook`). Once verified, an immutable PDF invoice is created under **Plans & billing → Billing History** and emailed to your account email.

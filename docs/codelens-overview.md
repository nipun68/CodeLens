# CodeLens — Product Architecture & Features Overview

**CodeLens (Program Intelligence Platform)** combines a developer code workspace, static AST analyzer, isolated multi-language execution & hybrid container tracing engine, interactive data structure visualizers, AI assistance (XYZ & AI Mentor), learning roadmaps, and Razorpay INR billing.

---

## 1. System Architecture

| Layer | Technology | Entrypoints & Responsibilities |
|---|---|---|
| **Frontend SPA** | React 19 + Vite 7 (`client/`) | Monaco editor (`StudioWorkspace.jsx`), workspace (`Workspace.jsx`), visualizers (`Algorithms.jsx`), `AiMentor.jsx`, `CareerGoal.jsx`, `Subscription.jsx`, `PaymentResult.jsx`, draggable `XyzHelpWidget.jsx` |
| **Backend API** | Node.js + Express 5 (`server/`) | API entry (`server/index.js`), rate limits & CORS (`securityMiddleware.js`), JWT/cookie auth (`authMiddleware.js`), MVC routes & services (`routes/`, `controllers/`, `services/`) |
| **Database** | MongoDB Atlas (with local JSON fallback in dev/test) | `Account`, `OtpChallenge`, `PasswordReset`, `UserSubscription`, `SubscriptionPlan`, `SubscriptionOrder`, `PaymentTransaction`, `WebhookEvent`, `AiUsage`, `AiConversation`, `InvoiceRecord`, `EmailDeliveryLog`, `LearningGoal` |
| **Execution Sandbox** | Isolated Judge0 provider (`JUDGE0_URL`) | Sandboxed compilation & execution for Python, Java, C++, and Node.js (`server/execution.js`) |
| **AI & Telemetry** | Azure AI Foundry + Official AppInsights SDK | `aiService.js`, `aiAssistantService.js`, `aiQuotaService.js`, `telemetryService.js` |
| **Billing & Invoicing** | Razorpay SDK (`INR`), PDFKit | `razorpayProvider.js`, `billingService.js`, `invoiceService.js`, `pdfInvoiceService.js` |

---

## 2. Core Platform Features

- **Workspace & Studio (`#workspace`, `#studio`)**: Multi-file/multi-language code editing (`main.js`, `main.py`, `Main.java`, `main.cpp`), static AST checks (JavaScript via Acorn + HTML/CSS rules), Big-O complexity analyzer, Run, and Run & Trace modes.
- **Interactive Data Structure Visualizers (`#algorithms`, `#studio`)**: Frame-by-frame scrubber over Arrays, Stacks, Queues, Linked Lists, Binary Trees/BSTs, Heaps, Graphs, Maps, and Sets.
- **CodeLens AI Mentor (`#mentor`)**: Context-grounded explanations, complexity analysis, DSA drills, hints, and Pro interview prep without fabricated runtime outputs.
- **XYZ Website Help Assistant**: Always-accessible draggable floating chat widget grounded in approved CodeLens documentation (`xyzKnowledgeService.js`).
- **Gamified Learning & Career Goals (`#templates`, `#roadmap`, `#checkin`, `#progress`, `#career`)**: Built-in & custom learning paths (`+25 XP`), daily UTC check-ins (`+10 XP` + 91-day heatmap), snippet library, and Career Goal Mode skill assessments.
- **Subscriptions, Razorpay Checkout & Invoices (`#subscription`, `/billing?orderId=...`)**: Free, Pro, and Pro Max entitlements, server-priced INR checkouts via official Razorpay SDK & Checkout JS, HMAC-SHA256 verification & raw-body webhooks, automated A4 PDF invoices, and email confirmations.

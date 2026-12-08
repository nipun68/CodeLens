# Testing & Acceptance Criteria

## Automated Test Suites

| Suite | Command | Coverage |
| --- | --- | --- |
| Azure AI Integration | `node --test tests/azure-ai.test.js` | Valid Foundry config, Azure OpenAI routing, secret redaction, missing creds, invalid deployment, timeout, rate limit, malformed response, prompt/output caps, XYZ retrieval, static vs executed honesty |
| AI Quotas & Assistants | `node --test tests/ai-quotas.test.js` | Free 2-message limit, zero-quota upgrade prompt, Pro entitlements, concurrent burst atomicity, failed-provider rollback, period reset keys, ownership checks, Career Goal assessment |
| Razorpay Billing & Webhooks | `node --test tests/razorpay-billing.test.js` | Server INR pricing, order creation, HMAC-SHA256 verify, Pro->Pro Max upgrade, payment replay/tampering guards, raw-body webhook idempotency (`payment.authorized`, `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`), PDF ownership, production validation |
| Invoices & Email Retries | `node --test tests/invoices.test.js` | Non-GST receipt vs GST CGST+SGST/IGST tax invoice, snapshot immutability, duplicate prevention, PDF binary output, unauthorized download 404, SMTP failure & retry queue, credit notes |
| Core CodeLens Regression | `npm test` | Existing auth, OTP, password recovery, OAuth, upload, analyzer, API 404, execution, and all SaaS suites |
| Browser E2E Regression | `npm run test:browser` | Desktop & mobile layouts, Financial Design System tokens, workspace workflows, demo billing, theme toggle |

## Verification Scope Distinction

- **Locally Tested (Mocked Providers / Isolated Temp DB)**:
  - All Azure AI Foundry error/success/redaction paths via deterministic HTTP `fetch` mocks.
  - All Razorpay order creation, HMAC-SHA256 verification, raw-body webhook verification, replay, tampering, refund, PDF invoice, and email retry flows against isolated Express + local JSON storage and mocked official Razorpay SDK client.
- **Not Live-Verified Without Merchant Keys**:
  - Live Razorpay API order creation requires `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` configured in `.env`.
  - Live MongoDB Atlas cluster write tests (`MONGODB_URI` connection tested only against configured environment if running).

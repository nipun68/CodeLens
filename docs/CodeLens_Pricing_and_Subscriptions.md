# CodeLens — Pricing, Subscriptions & Entitlements

All plan definitions, prices, quotas, and feature flags are **authoritatively defined on the server** (`server/config/plans.js` and `.env`). The frontend displays catalog data from `GET /api/billing/plans` and never dictates checkout amounts.

---

## 1. Plan Comparison & Feature Entitlements

| Feature / Limit | CodeLens Free (`free`) | CodeLens Pro (`pro_monthly` / `pro_yearly`) | CodeLens Pro Max (`pro_max_monthly` / `pro_max_yearly`) | Config Environment Overrides |
|---|---|---|---|---|
| **Monthly Price (INR)** | `₹0 / month` | `₹199 / month` (`19900` paise) | `₹499 / month` (`49900` paise) | `PRO_MONTHLY_PRICE_INR=199`, `PRO_MAX_MONTHLY_PRICE_INR=499` |
| **Shared AI Quota (XYZ + AI Mentor)** | **`2`** per month (default) | **`200`** per month (default) | **`1000`** per month (default) | `AI_FREE_QUOTA`, `AI_PRO_QUOTA`, `AI_PRO_MAX_QUOTA` |
| **Static Code Reviews** | `10` per UTC day | `100` per UTC day | `500` per UTC day | `FREE_ANALYSES_PER_DAY`, `PRO_ANALYSES_PER_DAY`, `PRO_MAX_ANALYSES_PER_DAY` |
| **Saved Code Snippets** | Up to `5` | Up to `500` | Up to `2000` | `FREE_MAX_SNIPPETS`, `PRO_MAX_SNIPPETS`, `PRO_MAX_MAX_SNIPPETS` |
| **Custom Learning Paths** | `0` (`4` built-in paths) | Up to `30` custom paths | Up to `100` custom paths | `PRO_MAX_TOPICS`, `PRO_MAX_TOPICS_LIMIT` |
| **Visualizers & Tracing** | `Array` only (`400` trace steps) | `Array`, `Stack`, `Queue`, `Linked List`, `Heap`, `Tree`, `Graph` + Call Stack & Memory (`1500` steps) | All visualizers + Detailed Execution Telemetry (`5000` steps) | `PRO_MAX_TRACE_STEPS`, `PRO_MAX_MAX_TRACE_STEPS` |
| **AI Optimization Strategies** | Locked | Single-strategy Optimization & Refactor (`1` strategy) | Multi-strategy Optimization (`3` strategies) + Priority AI | `aiMultipleOptimizationStrategies`, `priorityAiProcessing` |
| **Career Goal Mode & Analytics** | Career basics & self-assessment | Company Goal Mode & Learning Analytics | Full Analytics & Priority Processing | `companyGoalMode`, `learningAnalytics` |

---

## 2. Razorpay Billing Architecture

CodeLens uses **Razorpay** (`server/config/billingConfig.js`, `server/services/payments/razorpayProvider.js`) as its active payment gateway:

- **Test Mode (`rzp_test_...`)**: Uses official Razorpay Test keys and Test Checkout / Webhooks without live bank charges.
- **Live Mode (`rzp_live_...`, production)**: Requires `NODE_ENV=production`, `RAZORPAY_ENABLED=true`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, plus HTTPS `FRONTEND_URL` and `BACKEND_URL`.
- *(In isolated non-production local tests, `DEMO_BILLING=true` remains available only when `RAZORPAY_KEY_ID` is not set and `confirmDemo: true` is passed.)*

---

## 3. Subscription Lifecycle & Authoritative Verification

- **No Client-Side Activation**: Paid tiers (`pro` and `pro_max`) never activate from client state alone.
- **Razorpay Checkout Flow**:
  1. Authenticated registered user initiates `POST /api/payments/create-order` with selected `planId` / `tier` / `interval`.
  2. Backend resolves server-side INR paise price, creates a Razorpay Order (`orders.create`), and persists `SubscriptionOrder` (`PENDING`) + `PaymentTransaction`.
  3. Browser completes Razorpay Checkout (`https://checkout.razorpay.com/v1/checkout.js`) and posts `{ orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature }` to `POST /api/payments/verify`.
  4. **Authoritative Verification**: Backend validates HMAC-SHA256 signature and confirms payment capture (`status === 'captured'`, exact paise amount, `currency === 'INR'`) via the Razorpay SDK (`payments.fetch`) and/or `POST /api/payments/webhook` (`payment.captured` / `order.paid`).
- **Period, Grace & Cancellation Rules**:
  - Monthly subscriptions run 1 UTC month; yearly subscriptions run 1 UTC year (`addBillingPeriod()`).
  - Grace period after expiry defaults to `RAZORPAY_GRACE_PERIOD_DAYS=3` days (`grace_period` status before transitioning to `expired`).
  - **Cancellation (`POST /api/billing/cancel`)**: Supports scheduled cancellation at period end (`cancelAtPeriodEnd: true`) or immediate cancellation (`immediate: true`). Saved snippets and progress are preserved.
- **Invoicing, Refunds & Credit Notes**:
  - Confirmed payments create one immutable `InvoiceRecord` (`type: 'receipt'` or GST `'invoice'`), generate a downloadable A4 PDF (`GET /api/billing/invoices/:invoiceNumber/pdf`), and queue confirmation email delivery.
  - Verified `refund.processed` webhooks revoke access to Free and issue an immutable **Credit Note** (`CL-CN-...`).

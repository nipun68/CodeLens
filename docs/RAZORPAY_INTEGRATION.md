# Razorpay Payment Gateway Integration

CodeLens uses **Razorpay** (official Node.js SDK `razorpay` + standard Razorpay Checkout JS) as its sole active payment gateway for **INR (`paise`)** subscriptions (**Free**, **Pro**, and **Pro Max**). Legacy PayPort PG V2 code, adapters, sandbox simulation routes, and environment variables have been retired; historical `provider: 'payport'` database records remain read-only audit records and cannot trigger Razorpay verification or webhooks.

## Architecture Overview

| Component | File | Purpose |
|---|---|---|
| **SDK Adapter** | `server/services/payments/razorpayProvider.js` | Wraps official `razorpay` SDK (`orders.create`, `payments.fetch`, `payments.capture`, `orders.fetchPayments`, `payments.refund`) and timing-safe HMAC-SHA256 verification. |
| **Config & Validation** | `server/config/billingConfig.js`, `server/config/plans.js` | Loads `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, authoritative INR plan prices (`PRO_MONTHLY_PRICE_MINOR`, `PRO_YEARLY_PRICE_MINOR`, `PRO_MAX_MONTHLY_PRICE_MINOR`, `PRO_MAX_YEARLY_PRICE_MINOR`), and production startup checks. |
| **Billing Service** | `server/services/billingService.js` | Server-side order creation, idempotency reuse, signature + payment verification, webhook event routing, invoice PDF generation, credit notes, and subscription cancellation. |
| **Routes & Controllers** | `server/routes/billingRoutes.js`, `server/controllers/billingController.js`, `server/index.js` | Exposes `POST /api/payments/create-order`, `POST /api/payments/verify`, `GET /api/payments/status/:orderId`, `POST /api/payments/webhook` (mounted with `express.raw` before `express.json()`), and `GET /api/billing/plans`. |
| **Frontend Checkout** | `client/index.html`, `client/src/pages/Subscription.jsx`, `client/src/pages/PaymentResult.jsx` | Loads `https://checkout.razorpay.com/v1/checkout.js`, opens Razorpay Checkout modal, submits verification payload to `/api/payments/verify`, and renders real-time order/invoice status. |

## Environment Variables

```dotenv
DEMO_BILLING=false
BILLING_CURRENCY=INR
PRO_MONTHLY_PRICE_INR=199
PRO_MONTHLY_PRICE_MINOR=19900
PRO_MAX_MONTHLY_PRICE_INR=499
PRO_MAX_MONTHLY_PRICE_MINOR=49900

RAZORPAY_ENABLED=true
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
RAZORPAY_WEBHOOK_MAX_AGE_MS=300000
RAZORPAY_GRACE_PERIOD_DAYS=3
```

Never expose `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET` in client code or `VITE_*` variables.

## End-to-End Checkout & Webhook Flow

1. **Order Creation (`POST /api/payments/create-order`)**:
   - Authenticated registered account selects a paid plan (`pro_monthly`, `pro_yearly`, `pro_max_monthly`, `pro_max_yearly`, `pro`, `pro_max`).
   - Backend resolves authoritative INR `amountMinor` (paise) from `server/config/plans.js`, creates a Razorpay Order (`razorpay.orders.create`), persists `SubscriptionOrder` (`PENDING`) and `PaymentTransaction`, and returns `{ orderId, razorpayOrderId, keyId, amountMinor, currency: 'INR', prefill }`.
2. **Checkout Verification (`POST /api/payments/verify`)**:
   - After Razorpay Checkout completes, the frontend sends `{ orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature }`.
   - Backend checks ownership (`order.accountId === req.accountId`), rejects cross-order payment replay, verifies `HMAC-SHA256(razorpay_order_id + '|' + razorpay_payment_id, RAZORPAY_KEY_SECRET)` via `crypto.timingSafeEqual()`, fetches payment via `razorpay.payments.fetch(razorpay_payment_id)`, confirms matching `order_id`, exact paise amount, and `'INR'` currency (capturing `'authorized'` payments if needed), activates subscription entitlements, issues PDF invoice, and emails confirmation.
3. **Webhook Processing (`POST /api/payments/webhook`)**:
   - Mounted **before** `express.json()` with `express.raw({ type: 'application/json', limit: '64kb' })`.
   - Verifies `X-Razorpay-Signature` via timing-safe HMAC-SHA256 over the raw request `Buffer` and `RAZORPAY_WEBHOOK_SECRET`.
   - Claims delivery idempotently in `WebhookEvent` (`provider: 'razorpay'`, `deliveryId`).
   - Handles `payment.authorized` (transitions to `PROCESSING` only — does NOT activate), `payment.captured` & `order.paid` (validates amount/currency and atomically activates subscription + invoice), `payment.failed` (`FAILED`), `refund.created` (`REFUND_PENDING`), and `refund.processed` (`REFUNDED` + downgrade to `free` + Credit Note PDF).

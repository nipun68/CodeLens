# Payment Security & State Machine

## Auditable Payment State Machine

Implemented in [`server/services/payments/paymentProvider.js`](../server/services/payments/paymentProvider.js):

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> PENDING
    CREATED --> FAILED
    CREATED --> CANCELLED
    PENDING --> PROCESSING
    PENDING --> SUCCESS
    PENDING --> FAILED
    PENDING --> EXPIRED
    PENDING --> CANCELLED
    PROCESSING --> SUCCESS
    PROCESSING --> FAILED
    PROCESSING --> EXPIRED
    SUCCESS --> REFUND_PENDING
    SUCCESS --> REFUNDED
    SUCCESS --> DISPUTED
    REFUND_PENDING --> REFUNDED
    REFUND_PENDING --> DISPUTED
    DISPUTED --> REFUNDED
    DISPUTED --> SUCCESS
```

Every transition updates `SubscriptionOrder.status` and appends an immutable timestamped entry to `PaymentTransaction.stateHistory`.

## Security Controls Enforced

1. **Raw-Body HMAC-SHA256 Webhook Verification**:
   - `/api/payments/webhook` is mounted with `express.raw({ type: 'application/json', limit: '64kb' })` before `express.json()` in `server/index.js`.
   - HMAC-SHA256 is computed over the exact unparsed `Buffer` using `RAZORPAY_WEBHOOK_SECRET`.
2. **Checkout Signature & Gateway Capture Verification**:
   - `/api/payments/verify` computes `HMAC-SHA256("${razorpay_order_id}|${razorpay_payment_id}", RAZORPAY_KEY_SECRET)` and fetches the payment record directly from Razorpay (`payments.fetch`) to verify status, amount, and INR currency.
3. **Timing-Safe Comparison & Length Pre-Check**:
   - Byte-length equality is verified before `crypto.timingSafeEqual()`.
4. **Replay Protection & Idempotency**:
   - `x-razorpay-event-id` (or payload SHA-256 fallback) is claimed atomically in `WebhookEvent` with a unique compound index `(provider, deliveryId)`. Duplicate deliveries return `{ received: true, duplicate: true }` with zero side effects.
   - `razorpayPaymentId` carries a unique partial index across `SubscriptionOrder` and `PaymentTransaction` so one payment ID can never unlock multiple orders.
5. **Authoritative Server Pricing & Ownership Scoping**:
   - Checkout amounts are read exclusively from `server/config/plans.js` (`amountMinor` in paise); client-supplied amounts, currencies, or statuses are rejected/ignored.
   - All verify and status endpoints enforce `order.accountId === req.accountId`.
6. **Secret & Log Hygiene**:
   - `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` are never returned in API responses or logs and are stripped by `sanitizeAiOutput()` and `redactTelemetryValue()`.

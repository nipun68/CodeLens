# Subscription Lifecycle

## Lifecycle States & Transitions

CodeLens tracks subscriptions in the `UserSubscription` collection (`server/models/saasModels.js`) and resolves effective entitlements dynamically in [`server/services/entitlementService.js`](../server/services/entitlementService.js).

```mermaid
stateDiagram-v2
    [*] --> inactive
    inactive --> pending : Checkout Created
    pending --> active : Verified Webhook (SUCCESS)
    pending --> inactive : Payment Failed / Expired / Cancelled
    active --> active : Renewal Verified
    active --> grace_period : Period Ended (within RAZORPAY_GRACE_PERIOD_DAYS)
    grace_period --> expired : Grace Window Elapsed
    active --> cancelled : Immediate Cancel / Downgrade
    active --> refunded : Verified Refund Webhook
```

## Supported Flows

- **New Subscription**: Order stays `PENDING` until Razorpay verification (`/api/payments/verify`) or signed webhook (`payment.captured` / `order.paid`) confirms `SUCCESS`, then `tier` becomes `'pro'` or `'pro_max'` with `currentPeriodStart` and `currentPeriodEnd`.
- **Renewal & Failed Renewal**: Only verified `SUCCESS` events extend `currentPeriodEnd`; unverified or failed payments never extend access.
- **Expiration & Grace Period**: `resolveSubscriptionLifecycle()` checks `currentPeriodEnd <= now`. If `gracePeriodEnd > now`, status enters `grace_period`; once elapsed, status becomes `expired` and entitlements automatically revert to Free.
- **Cancellation & Downgrade**: Cancelling at period end (`cancelAtPeriodEnd: true`) preserves Pro access until `currentPeriodEnd`; immediate cancellation reverts to Free while keeping user snippets and learning progress intact.
- **Refund**: Verified `REFUNDED` event transitions subscription to `refunded` (effective tier `'free'`) and triggers an immutable Credit Note.

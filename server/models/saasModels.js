import mongoose from 'mongoose';

/**
 * 1. UserSubscription — Authoritative subscription lifecycle record per account
 */
const userSubscriptionSchema = new mongoose.Schema({
  _id: String,
  accountId: { type: String, required: true, unique: true, index: true },
  planId: { type: String, required: true, enum: ['free', 'pro_monthly', 'pro_yearly', 'pro_max', 'pro_max_monthly', 'pro_max_yearly'], default: 'free' },
  tier: { type: String, required: true, enum: ['free', 'pro', 'pro_max'], default: 'free' },
  status: {
    type: String,
    required: true,
    enum: ['inactive', 'pending', 'active', 'trialing', 'past_due', 'grace_period', 'cancelled', 'expired', 'refunded'],
    default: 'inactive'
  },
  interval: { type: String, enum: ['forever', 'monthly', 'yearly'], default: 'monthly' },
  provider: { type: String, enum: ['none', 'demo', 'razorpay', 'payport', 'stripe'], default: 'none' },
  providerSubscriptionId: { type: String, default: null },
  providerCustomerId: { type: String, default: null },
  currentPeriodStart: { type: Date, default: null },
  currentPeriodEnd: { type: Date, default: null },
  gracePeriodEnd: { type: Date, default: null },
  cancelAtPeriodEnd: { type: Boolean, default: false },
  cancelledAt: { type: Date, default: null },
  lastOrderId: { type: String, default: null },
  planVersion: { type: String, default: '2026.1' }
}, { timestamps: true });

userSubscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });

/**
 * 2. SubscriptionPlan — Catalog snapshot & configurable plan registry
 */
const subscriptionPlanSchema = new mongoose.Schema({
  _id: String,
  planId: { type: String, required: true, unique: true },
  tier: { type: String, required: true, enum: ['free', 'pro', 'pro_max'] },
  name: { type: String, required: true },
  priceMinor: { type: Number, required: true, min: 0 },
  currency: { type: String, required: true, default: 'USD' },
  interval: { type: String, required: true, enum: ['forever', 'monthly', 'yearly'] },
  aiQuota: { type: mongoose.Schema.Types.Mixed, required: true },
  entitlements: { type: mongoose.Schema.Types.Mixed, required: true },
  active: { type: Boolean, default: true },
  version: { type: String, required: true }
}, { timestamps: true });

/**
 * 3. SubscriptionOrder — Authoritative server-priced checkout orders & Razorpay payment state
 *    Preserves historical provider records (e.g., legacy 'payport') strictly for read-only auditability.
 */
const subscriptionOrderSchema = new mongoose.Schema({
  _id: String,
  orderId: { type: String, required: true, unique: true },
  accountId: { type: String, required: true, index: true },
  workspaceId: { type: String, default: null },
  planId: { type: String, required: true },
  tier: { type: String, required: true, enum: ['free', 'pro', 'pro_max'] },
  interval: { type: String, required: true, enum: ['monthly', 'yearly'] },
  amountMinor: { type: Number, required: true, min: 0 },
  amountInRupees: { type: Number, default: null, min: 0 },
  amountInPaise: { type: Number, default: null, min: 0 },
  baseAmountPaise: { type: Number, default: null, min: 0 },
  payableAmountPaise: { type: Number, default: null, min: 0 },
  offsetPaise: { type: Number, default: 0, min: 0 },
  currency: { type: String, required: true },
  provider: { type: String, required: true, enum: ['razorpay', 'payport', 'stripe', 'demo'] },
  merchantId: { type: String, default: null },
  providerSessionId: { type: String, default: null },
  razorpayOrderId: { type: String, default: null },
  razorpayPaymentId: { type: String, default: null },
  razorpaySignatureVerified: { type: Boolean, default: false },
  checkoutUrl: { type: String, default: null },
  status: {
    type: String,
    required: true,
    enum: ['CREATED', 'PENDING', 'PROCESSING', 'SUCCESS', 'FAILED', 'EXPIRED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED', 'DISPUTED'],
    default: 'CREATED'
  },
  gatewayStatus: { type: String, default: null },
  idempotencyKey: { type: String, default: null },
  webhookDeliveryIds: { type: [String], default: [] },
  failureReason: { type: String, default: null },
  gatewayMetadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  planSnapshot: { type: mongoose.Schema.Types.Mixed, default: {} },
  billingDetails: { type: mongoose.Schema.Types.Mixed, default: {} },
  expiresAt: { type: Date, default: null },
  paidAt: { type: Date, default: null }
}, { timestamps: true });

subscriptionOrderSchema.index({ accountId: 1, createdAt: -1 });
subscriptionOrderSchema.index({ accountId: 1, status: 1 });
subscriptionOrderSchema.index({ accountId: 1, idempotencyKey: 1 }, { sparse: true });
subscriptionOrderSchema.index(
  { providerSessionId: 1 },
  { unique: true, partialFilterExpression: { providerSessionId: { $type: 'string' } } }
);
subscriptionOrderSchema.index(
  { razorpayOrderId: 1 },
  { unique: true, partialFilterExpression: { razorpayOrderId: { $type: 'string' } } }
);
subscriptionOrderSchema.index(
  { razorpayPaymentId: 1 },
  { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } }
);

/**
 * 4. PaymentTransaction — Auditable payment ledger & state transitions
 */
const paymentTransactionSchema = new mongoose.Schema({
  _id: String,
  transactionId: { type: String, required: true, unique: true },
  orderId: { type: String, required: true, index: true },
  accountId: { type: String, required: true, index: true },
  workspaceId: { type: String, default: null },
  provider: { type: String, required: true, enum: ['razorpay', 'payport', 'stripe', 'demo'] },
  merchantId: { type: String, default: null },
  providerPaymentId: { type: String, default: null, index: true },
  razorpayOrderId: { type: String, default: null },
  razorpayPaymentId: { type: String, default: null },
  razorpayRefundId: { type: String, default: null },
  providerReference: { type: String, default: null }, // e.g., UTR / bank RRN / Razorpay payment ID (non-secret)
  amountMinor: { type: Number, required: true, min: 0 },
  amountInRupees: { type: Number, default: null, min: 0 },
  amountInPaise: { type: Number, default: null, min: 0 },
  baseAmountPaise: { type: Number, default: null, min: 0 },
  payableAmountPaise: { type: Number, default: null, min: 0 },
  currency: { type: String, required: true },
  status: {
    type: String,
    required: true,
    enum: ['CREATED', 'PENDING', 'PROCESSING', 'SUCCESS', 'FAILED', 'EXPIRED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED', 'DISPUTED'],
    default: 'CREATED'
  },
  gatewayStatus: { type: String, default: null },
  webhookDeliveryIds: { type: [String], default: [] },
  stateHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  failureReason: { type: String, default: null },
  refundAmountMinor: { type: Number, default: 0 },
  refundReason: { type: String, default: null },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  paidAt: { type: Date, default: null }
}, { timestamps: true });

paymentTransactionSchema.index({ accountId: 1, createdAt: -1 });
paymentTransactionSchema.index(
  { razorpayPaymentId: 1 },
  { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } }
);

/**
 * 5. WebhookEvent — Idempotent replay-protected webhook delivery log
 */

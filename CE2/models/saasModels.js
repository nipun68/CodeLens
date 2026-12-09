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
const webhookEventSchema = new mongoose.Schema({
  _id: String,
  provider: { type: String, required: true },
  deliveryId: { type: String, required: true },
  eventType: { type: String, required: true },
  orderId: { type: String, default: null, index: true },
  providerPaymentId: { type: String, default: null },
  signatureVerified: { type: Boolean, required: true, default: false },
  payloadHash: { type: String, required: true },
  status: { type: String, enum: ['RECEIVED', 'PROCESSED', 'DUPLICATE', 'REJECTED', 'FAILED'], default: 'RECEIVED' },
  error: { type: String, default: null },
  receivedAt: { type: Date, default: Date.now },
  processedAt: { type: Date, default: null }
}, { timestamps: true });

webhookEventSchema.index({ provider: 1, deliveryId: 1 }, { unique: true });

/**
 * 6. AiUsage — Atomic quota tracking and cost telemetry per user/assistant/period
 */
const aiUsageSchema = new mongoose.Schema({
  _id: String,
  accountId: { type: String, required: true },
  assistantType: { type: String, required: true, enum: ['shared', 'mentor', 'xyz', 'speech'] },
  periodKey: { type: String, required: true }, // e.g., '2026-11', '2026-11-30', or 'lifetime'
  usedCount: { type: Number, required: true, default: 0, min: 0 },
  reservedCount: { type: Number, required: true, default: 0, min: 0 },
  leases: { type: [new mongoose.Schema({ token: String, until: Date }, { _id: false })], default: undefined },
  quotaLimit: { type: Number, required: true, min: 0 },
  totalInputTokens: { type: Number, default: 0, min: 0 },
  totalOutputTokens: { type: Number, default: 0, min: 0 },
  estimatedCostUsd: { type: Number, default: 0, min: 0 },
  resetAt: { type: Date, default: null }
}, { timestamps: true });

aiUsageSchema.index({ accountId: 1, assistantType: 1, periodKey: 1 }, { unique: true });

/**
 * 7. AiConversation — Persistent conversation history with retention TTL
 */
const aiConversationSchema = new mongoose.Schema({
  _id: String,
  conversationId: { type: String, required: true, unique: true },
  accountId: { type: String, required: true },
  assistantType: { type: String, required: true, enum: ['mentor', 'xyz'] },
  title: { type: String, default: 'New Conversation' },
  messages: { type: [mongoose.Schema.Types.Mixed], default: [] },
  contextMeta: { type: mongoose.Schema.Types.Mixed, default: {} },
  expiresAt: { type: Date, default: null }
}, { timestamps: true });

aiConversationSchema.index({ accountId: 1, assistantType: 1, updatedAt: -1 });
aiConversationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/**
 * 8. InvoiceRecord — Immutable historical invoice / receipt / credit-note snapshots
 */
const invoiceRecordSchema = new mongoose.Schema({
  _id: String,
  invoiceNumber: { type: String, required: true, unique: true },
  accountId: { type: String, required: true },
  orderId: { type: String, required: true },
  transactionId: { type: String, default: null },
  type: { type: String, required: true, enum: ['invoice', 'receipt', 'credit_note'], default: 'receipt' },
  parentInvoiceId: { type: String, default: null },
  immutable: { type: Boolean, default: true },
  sellerSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  buyerSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  planSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  lineItems: { type: [mongoose.Schema.Types.Mixed], required: true },
  subtotalMinor: { type: Number, required: true },
  discountMinor: { type: Number, default: 0 },
  taxableMinor: { type: Number, default: null },
  taxBreakdown: { type: mongoose.Schema.Types.Mixed, required: true },
  totalMinor: { type: Number, required: true },
  currency: { type: String, required: true },
  status: { type: String, required: true, enum: ['PAID', 'REFUNDED', 'VOID', 'CREDIT_NOTE_ISSUED'], default: 'PAID' },
  paymentGateway: { type: String, default: 'razorpay' },
  razorpayOrderId: { type: String, default: null },
  razorpayPaymentId: { type: String, default: null },
  paymentMethod: { type: String, default: null },
  paymentReference: { type: String, default: null },
  billingPeriodStart: { type: Date, default: null },
  billingPeriodEnd: { type: Date, default: null },
  pdfFileName: { type: String, default: null },
  emailDeliveryStatus: { type: String, enum: ['queued', 'sent', 'retrying', 'failed', 'skipped'], default: 'queued' },
  emailSentAt: { type: Date, default: null },
  lastEmailError: { type: String, default: null },
  issuedAt: { type: Date, required: true, default: Date.now }
}, { timestamps: true });

invoiceRecordSchema.index({ accountId: 1, issuedAt: -1 });
invoiceRecordSchema.index({ orderId: 1, type: 1 }, { unique: true });

/**
 * 9. EmailDeliveryLog — Transactional email audit & retry queue
 */
const emailDeliveryLogSchema = new mongoose.Schema({
  _id: String,
  logId: { type: String, required: true, unique: true },
  accountId: { type: String, default: null, index: true },
  recipient: { type: String, required: true },
  templateType: { type: String, required: true },
  relatedEntityId: { type: String, default: null, index: true },
  status: { type: String, required: true, enum: ['queued', 'sent', 'failed', 'retrying'], default: 'queued' },
  attempts: { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 4 },
  nextRetryAt: { type: Date, default: null },
  lastError: { type: String, default: null },
  messageId: { type: String, default: null },
  mode: { type: String, default: null },
  payloadMeta: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true });

emailDeliveryLogSchema.index({ status: 1, nextRetryAt: 1 });

/**
 * 10. LearningGoal — Career Goal Mode roadmaps, assessments, weak topics & progress
 */
const learningGoalSchema = new mongoose.Schema({
  _id: String,
  accountId: { type: String, required: true, unique: true },
  targetRole: { type: String, required: true, default: 'software-engineer-intern' },
  customRoleTitle: { type: String, default: '' },
  experienceLevel: { type: String, enum: ['beginner', 'intermediate', 'advanced'], default: 'beginner' },
  skillAssessment: { type: mongoose.Schema.Types.Mixed, default: {} },
  roadmapModules: { type: [mongoose.Schema.Types.Mixed], default: [] },
  weeklyObjectives: { type: [mongoose.Schema.Types.Mixed], default: [] },
  weakTopics: { type: [String], default: [] },
  practiceHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  projectRecommendations: { type: [mongoose.Schema.Types.Mixed], default: [] }
}, { timestamps: true });

export const UserSubscription = mongoose.models.UserSubscription || mongoose.model('UserSubscription', userSubscriptionSchema);
export const SubscriptionPlan = mongoose.models.SubscriptionPlan || mongoose.model('SubscriptionPlan', subscriptionPlanSchema);
export const SubscriptionOrder = mongoose.models.SubscriptionOrder || mongoose.model('SubscriptionOrder', subscriptionOrderSchema);
export const PaymentTransaction = mongoose.models.PaymentTransaction || mongoose.model('PaymentTransaction', paymentTransactionSchema);
export const WebhookEvent = mongoose.models.WebhookEvent || mongoose.model('WebhookEvent', webhookEventSchema);
export const AiUsage = mongoose.models.AiUsage || mongoose.model('AiUsage', aiUsageSchema);
export const AiConversation = mongoose.models.AiConversation || mongoose.model('AiConversation', aiConversationSchema);
export const InvoiceRecord = mongoose.models.InvoiceRecord || mongoose.model('InvoiceRecord', invoiceRecordSchema);
export const EmailDeliveryLog = mongoose.models.EmailDeliveryLog || mongoose.model('EmailDeliveryLog', emailDeliveryLogSchema);
export const LearningGoal = mongoose.models.LearningGoal || mongoose.model('LearningGoal', learningGoalSchema);

export default {
  UserSubscription,
  SubscriptionPlan,
  SubscriptionOrder,
  PaymentTransaction,
  WebhookEvent,
  AiUsage,
  AiConversation,
  InvoiceRecord,
  EmailDeliveryLog,
  LearningGoal
};

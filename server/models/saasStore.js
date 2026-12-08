import { randomUUID } from 'node:crypto';
import {
  isMongoConnected,
  getLocalStore,
  persistLocalStore,
  withResourceLock
} from '../store.js';
import {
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
} from './saasModels.js';

const clone = (v) => (v === null || v === undefined ? v : structuredClone(v));

// ============================================================================
// 1. USER SUBSCRIPTIONS
// ============================================================================

export async function getUserSubscription(accountId) {
  if (!accountId) return null;
  if (isMongoConnected()) {
    return UserSubscription.findOne({ accountId }).lean();
  }
  const local = getLocalStore();
  return clone(Object.values(local.subscriptions).find(s => s.accountId === accountId) || null);
}

export async function upsertUserSubscription(accountId, updates) {
  return withResourceLock(`sub:${accountId}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      return UserSubscription.findOneAndUpdate(
        { accountId },
        {
          $set: { ...updates, accountId, updatedAt: now },
          $setOnInsert: { _id: randomUUID(), createdAt: now }
        },
        { upsert: true, new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = Object.values(local.subscriptions).find(s => s.accountId === accountId);
    const id = existing?._id || randomUUID();
    const record = {
      _id: id,
      accountId,
      planId: 'free',
      tier: 'free',
      status: 'inactive',
      interval: 'monthly',
      provider: 'none',
      providerSubscriptionId: null,
      providerCustomerId: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      gracePeriodEnd: null,
      cancelAtPeriodEnd: false,
      cancelledAt: null,
      lastOrderId: null,
      planVersion: '2026.1',
      createdAt: existing?.createdAt || now.toISOString(),
      ...existing,
      ...updates,
      updatedAt: now.toISOString()
    };
    local.subscriptions[id] = record;
    await persistLocalStore();
    return clone(record);
  });
}

// ============================================================================
// 2. SUBSCRIPTION PLANS
// ============================================================================

export async function syncSubscriptionPlans(plansList) {
  const now = new Date();
  if (isMongoConnected()) {
    for (const p of plansList) {
      await SubscriptionPlan.updateOne(
        { planId: p.planId },
        {
          $set: {
            planId: p.planId,
            tier: p.tier,
            name: p.name,
            priceMinor: p.priceMinor,
            currency: p.currency,
            interval: p.interval,
            aiQuota: p.aiQuota,
            entitlements: p.entitlements,
            active: p.active,
            version: p.version
          },
          $setOnInsert: { _id: p.planId }
        },
        { upsert: true }
      );
    }
    return;
  }
  const local = getLocalStore();
  for (const p of plansList) {
    local.subscriptionPlans[p.planId] = {
      _id: p.planId,
      ...p,
      updatedAt: now.toISOString()
    };
  }
  await persistLocalStore();
}

// ============================================================================
// 3. SUBSCRIPTION ORDERS
// ============================================================================

export async function createSubscriptionOrder(order) {
  const now = new Date();
  const basePaise = order.baseAmountPaise ?? order.amountMinor;
  const doc = {
    _id: order._id || order.orderId,
    orderId: order.orderId,
    accountId: order.accountId,
    workspaceId: order.workspaceId || null,
    planId: order.planId,
    tier: order.tier,
    interval: order.interval,
    amountMinor: order.amountMinor,
    amountInRupees: order.amountInRupees ?? (Number.isFinite(order.amountMinor) ? Number((order.amountMinor / 100).toFixed(2)) : null),
    amountInPaise: order.amountInPaise ?? order.amountMinor,
    baseAmountPaise: basePaise,
    payableAmountPaise: order.payableAmountPaise ?? basePaise,
    offsetPaise: order.offsetPaise || 0,
    currency: order.currency,
    provider: order.provider,
    merchantId: order.merchantId || null,
    providerSessionId: order.providerSessionId || null,
    razorpayOrderId: order.razorpayOrderId || null,
    razorpayPaymentId: order.razorpayPaymentId || null,
    razorpaySignatureVerified: Boolean(order.razorpaySignatureVerified),
    checkoutUrl: order.checkoutUrl || null,
    status: order.status || 'CREATED',
    gatewayStatus: order.gatewayStatus || null,
    idempotencyKey: order.idempotencyKey || null,
    webhookDeliveryIds: order.webhookDeliveryIds || [],
    failureReason: order.failureReason || null,
    gatewayMetadata: order.gatewayMetadata || {},
    planSnapshot: order.planSnapshot || {},
    billingDetails: order.billingDetails || {},
    expiresAt: order.expiresAt || null,
    paidAt: order.paidAt || null
  };
  if (isMongoConnected()) {
    const created = await SubscriptionOrder.create(doc);
    return created.toObject();
  }
  const local = getLocalStore();
  if (local.subscriptionOrders[doc.orderId]) {
    const err = new Error('Duplicate order ID');
    err.code = 11000;
    throw err;
  }
  local.subscriptionOrders[doc.orderId] = {
    ...doc,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString()
  };
  await persistLocalStore();
  return clone(local.subscriptionOrders[doc.orderId]);
}

export async function getSubscriptionOrder(orderId) {
  if (!orderId) return null;
  if (isMongoConnected()) {
    return SubscriptionOrder.findOne({ orderId }).lean();
  }
  const local = getLocalStore();
  return clone(local.subscriptionOrders[orderId] || null);
}

export async function findOrderByProviderSession(providerSessionId) {
  if (!providerSessionId) return null;
  if (isMongoConnected()) {
    return SubscriptionOrder.findOne({
      $or: [{ providerSessionId }, { razorpayOrderId: providerSessionId }]
    }).lean();
  }
  const local = getLocalStore();
  return clone(
    Object.values(local.subscriptionOrders).find(
      o => o.providerSessionId === providerSessionId || o.razorpayOrderId === providerSessionId
    ) || null
  );
}

export async function findOrderByRazorpayPaymentId(razorpayPaymentId) {
  if (!razorpayPaymentId) return null;
  if (isMongoConnected()) {
    return SubscriptionOrder.findOne({ razorpayPaymentId }).lean();
  }
  const local = getLocalStore();
  return clone(Object.values(local.subscriptionOrders).find(o => o.razorpayPaymentId === razorpayPaymentId) || null);
}

export async function getOrderByIdOrPaymentId(idOrOrderId) {
  if (!idOrOrderId) return null;
  if (isMongoConnected()) {
    return SubscriptionOrder.findOne({
      $or: [{ orderId: idOrOrderId }, { razorpayOrderId: idOrOrderId }, { providerSessionId: idOrOrderId }]
    }).lean();
  }
  const local = getLocalStore();
  return clone(
    local.subscriptionOrders[idOrOrderId] ||
    Object.values(local.subscriptionOrders).find(
      o => o.razorpayOrderId === idOrOrderId || o.providerSessionId === idOrOrderId
    ) ||
    null
  );
}

export async function findOrderByIdempotencyKey(accountId, idempotencyKey) {
  if (!accountId || !idempotencyKey) return null;
  if (isMongoConnected()) {
    return SubscriptionOrder.findOne({ accountId, idempotencyKey }).lean();
  }
  const local = getLocalStore();
  return clone(Object.values(local.subscriptionOrders).find(o => o.accountId === accountId && o.idempotencyKey === idempotencyKey) || null);
}

export async function findActivePendingOrder(accountId, planId, expectedAmountInPaise = null, expectedCurrency = 'INR', now = new Date()) {
  if (!accountId || !planId) return null;
  const activeStatuses = ['CREATED', 'PENDING', 'PROCESSING'];
  const matchesPricing = (ord) => {
    if (!ord) return false;
    if (expectedAmountInPaise !== null && Number(ord.amountInPaise ?? ord.amountMinor) !== Number(expectedAmountInPaise)) {
      return false;
    }
    if (expectedCurrency && String(ord.currency || '').toUpperCase() !== String(expectedCurrency).toUpperCase()) {
      return false;
    }
    return true;
  };

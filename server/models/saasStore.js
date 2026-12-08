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
  if (isMongoConnected()) {
    const query = {
      accountId,
      planId,
      provider: 'razorpay',
      status: { $in: activeStatuses },
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]
    };
    if (expectedAmountInPaise !== null) query.amountMinor = Number(expectedAmountInPaise);
    if (expectedCurrency) query.currency = String(expectedCurrency).toUpperCase();
    const doc = await SubscriptionOrder.findOne(query).sort({ createdAt: -1 }).lean();
    return matchesPricing(doc) ? doc : null;
  }
  const local = getLocalStore();
  const nowMs = now.getTime();
  return clone(
    Object.values(local.subscriptionOrders)
      .filter(o =>
        o.accountId === accountId &&
        o.planId === planId &&
        o.provider === 'razorpay' &&
        activeStatuses.includes(o.status) &&
        matchesPricing(o) &&
        (!o.expiresAt || new Date(o.expiresAt).getTime() > nowMs)
      )
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null
  );
}

export async function listOrdersByAccount(accountId) {
  if (!accountId) return [];
  if (isMongoConnected()) {
    return SubscriptionOrder.find({ accountId }).sort({ createdAt: -1 }).lean();
  }
  const local = getLocalStore();
  return clone(
    Object.values(local.subscriptionOrders)
      .filter(o => o.accountId === accountId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
  );
}

export async function updateSubscriptionOrder(orderId, updates, allowedFromStatuses = null, appendDeliveryId = null) {
  return withResourceLock(`order:${orderId}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      const filter = { orderId };
      if (Array.isArray(allowedFromStatuses) && allowedFromStatuses.length > 0) {
        filter.status = { $in: allowedFromStatuses };
      }
      const updateOp = { $set: { ...updates, updatedAt: now } };
      if (appendDeliveryId) {
        updateOp.$addToSet = { webhookDeliveryIds: appendDeliveryId };
      }
      return SubscriptionOrder.findOneAndUpdate(
        filter,
        updateOp,
        { new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = local.subscriptionOrders[orderId];
    if (!existing) return null;
    if (Array.isArray(allowedFromStatuses) && allowedFromStatuses.length > 0) {
      if (!allowedFromStatuses.includes(existing.status)) return null;
    }
    Object.assign(existing, updates, { updatedAt: now.toISOString() });
    if (appendDeliveryId) {
      const set = new Set(existing.webhookDeliveryIds || []);
      set.add(appendDeliveryId);
      existing.webhookDeliveryIds = Array.from(set);
    }
    await persistLocalStore();
    return clone(existing);
  });
}

// ============================================================================
// 4. PAYMENT TRANSACTIONS
// ============================================================================

export async function createPaymentTransaction(tx) {
  const now = new Date();
  const basePaise = tx.baseAmountPaise ?? tx.amountMinor;
  const doc = {
    _id: tx.transactionId || randomUUID(),
    transactionId: tx.transactionId || `tx-${randomUUID()}`,
    orderId: tx.orderId,
    accountId: tx.accountId,
    workspaceId: tx.workspaceId || null,
    provider: tx.provider,
    merchantId: tx.merchantId || null,
    providerPaymentId: tx.providerPaymentId || null,
    razorpayOrderId: tx.razorpayOrderId || null,
    razorpayPaymentId: tx.razorpayPaymentId || null,
    razorpayRefundId: tx.razorpayRefundId || null,
    providerReference: tx.providerReference || null,
    amountMinor: tx.amountMinor,
    amountInRupees: tx.amountInRupees ?? (Number.isFinite(tx.amountMinor) ? Number((tx.amountMinor / 100).toFixed(2)) : null),
    amountInPaise: tx.amountInPaise ?? tx.amountMinor,
    baseAmountPaise: basePaise,
    payableAmountPaise: tx.payableAmountPaise ?? basePaise,
    currency: tx.currency,
    status: tx.status || 'CREATED',
    gatewayStatus: tx.gatewayStatus || null,
    webhookDeliveryIds: tx.webhookDeliveryIds || [],
    stateHistory: tx.stateHistory || [{ status: tx.status || 'CREATED', at: now.toISOString(), reason: 'Initial' }],
    failureReason: tx.failureReason || null,
    refundAmountMinor: tx.refundAmountMinor || 0,
    refundReason: tx.refundReason || null,
    metadata: tx.metadata || {},
    paidAt: tx.paidAt || null
  };
  if (isMongoConnected()) {
    const created = await PaymentTransaction.create(doc);
    return created.toObject();
  }
  const local = getLocalStore();
  local.paymentTransactions[doc.transactionId] = {
    ...doc,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString()
  };
  await persistLocalStore();
  return clone(local.paymentTransactions[doc.transactionId]);
}

export async function getTransactionByOrder(orderId) {
  if (!orderId) return null;
  if (isMongoConnected()) {
    return PaymentTransaction.findOne({ orderId }).sort({ createdAt: -1 }).lean();
  }
  const local = getLocalStore();
  const list = Object.values(local.paymentTransactions)
    .filter(t => t.orderId === orderId)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return clone(list[0] || null);
}

export async function updatePaymentTransaction(transactionId, updates, historyEntry = null, appendDeliveryId = null) {
  return withResourceLock(`tx:${transactionId}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      const updateOp = { $set: { ...updates, updatedAt: now } };
      if (historyEntry) updateOp.$push = { stateHistory: historyEntry };
      if (appendDeliveryId) updateOp.$addToSet = { webhookDeliveryIds: appendDeliveryId };
      return PaymentTransaction.findOneAndUpdate({ transactionId }, updateOp, { new: true, lean: true });
    }
    const local = getLocalStore();
    const existing = local.paymentTransactions[transactionId];
    if (!existing) return null;
    Object.assign(existing, updates, { updatedAt: now.toISOString() });
    if (historyEntry) {
      existing.stateHistory = [...(existing.stateHistory || []), historyEntry];
    }
    if (appendDeliveryId) {
      const set = new Set(existing.webhookDeliveryIds || []);
      set.add(appendDeliveryId);
      existing.webhookDeliveryIds = Array.from(set);
    }
    await persistLocalStore();
    return clone(existing);
  });
}

// ============================================================================
// 5. WEBHOOK EVENTS (IDEMPOTENCY & REPLAY GUARD)
// ============================================================================

export async function claimWebhookDelivery({ provider, deliveryId, eventType, orderId, providerPaymentId, signatureVerified, payloadHash }) {
  const key = `${provider}:${deliveryId}`;
  return withResourceLock(`wh:${key}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      try {
        const doc = await WebhookEvent.create({
          _id: key,
          provider,
          deliveryId,
          eventType,
          orderId: orderId || null,
          providerPaymentId: providerPaymentId || null,
          signatureVerified: Boolean(signatureVerified),
          payloadHash,
          status: 'RECEIVED',
          receivedAt: now
        });
        return { claimed: true, event: doc.toObject() };
      } catch (err) {
        if (err.code === 11000) {
          const existing = await WebhookEvent.findOne({ provider, deliveryId }).lean();
          return { claimed: false, existing };
        }
        throw err;
      }
    }
    const local = getLocalStore();
    if (local.webhookEvents[key]) {
      return { claimed: false, existing: clone(local.webhookEvents[key]) };
    }
    const doc = {
      _id: key,
      provider,
      deliveryId,
      eventType,
      orderId: orderId || null,
      providerPaymentId: providerPaymentId || null,
      signatureVerified: Boolean(signatureVerified),
      payloadHash,
      status: 'RECEIVED',
      error: null,
      receivedAt: now.toISOString(),
      processedAt: null
    };
    local.webhookEvents[key] = doc;
    await persistLocalStore();
    return { claimed: true, event: clone(doc) };
  });
}

export async function markWebhookEvent(provider, deliveryId, updates) {
  const key = `${provider}:${deliveryId}`;
  return withResourceLock(`wh:${key}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      return WebhookEvent.findOneAndUpdate(
        { provider, deliveryId },
        { $set: { ...updates, processedAt: now } },
        { new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = local.webhookEvents[key];
    if (!existing) return null;
    Object.assign(existing, updates, { processedAt: now.toISOString() });
    await persistLocalStore();
    return clone(existing);
  });
}

// ============================================================================
// 6. AI USAGE (ATOMIC CONCURRENCY-SAFE QUOTA ENFORCEMENT)
// ============================================================================

export async function getAiUsageRecord(accountId, assistantType, periodKey) {
  const key = `${accountId}:${assistantType}:${periodKey}`;
  if (isMongoConnected()) {
    return AiUsage.findOne({ accountId, assistantType, periodKey }).lean();
  }
  const local = getLocalStore();
  return clone(local.aiUsage[key] || null);

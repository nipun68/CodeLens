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

export async function listExpiringUserSubscriptions({ windowStart = new Date(), windowEnd } = {}) {
  const startDate = windowStart instanceof Date ? windowStart : new Date(windowStart);
  const endDate = windowEnd instanceof Date ? windowEnd : new Date(windowEnd || Date.now() + 5 * 86400000);
  const activeStatuses = ['active', 'trialing', 'grace_period'];
  const paidTiers = ['pro', 'pro_max'];

  if (isMongoConnected()) {
    return UserSubscription.find({
      tier: { $in: paidTiers },
      status: { $in: activeStatuses },
      currentPeriodEnd: { $gt: startDate, $lte: endDate }
    }).lean();
  }

  const startMs = startDate.getTime();
  const endMs = endDate.getTime();
  const local = getLocalStore();
  return clone(
    Object.values(local.subscriptions).filter(s => {
      if (!paidTiers.includes(s.tier) || !activeStatuses.includes(s.status) || !s.currentPeriodEnd) {
        return false;
      }
      const endTime = new Date(s.currentPeriodEnd).getTime();
      return Number.isFinite(endTime) && endTime > startMs && endTime <= endMs;
    })
  );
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

function requireLeaseStorage(lease) {
  if (lease && !isMongoConnected()) {
    throw Object.assign(new Error('Durable AI quota storage unavailable.'), { status: 503, expose: true });
  }
}

// Legacy assistants reserve unnamed slots. They must never settle a leased slot.
function reservedSlotFilter(lease, committing) {
  if (!lease) return { $expr: { $gt: ['$reservedCount', { $size: { $ifNull: ['$leases', []] } }] } };
  return { leases: { $elemMatch: { token: lease.token, ...(committing && { until: { $gt: new Date() } }) } } };
}

async function reclaimExpiredSlots(accountId, assistantType) {
  const now = new Date();
  const expired = { $filter: { input: '$leases', as: 'lease', cond: { $lte: ['$$lease.until', now] } } };
  await AiUsage.updateMany({ accountId, assistantType, 'leases.until': { $lte: now } }, [{ $set: {
    reservedCount: { $subtract: ['$reservedCount', { $size: expired }] },
    leases: { $filter: { input: '$leases', as: 'lease', cond: { $gt: ['$$lease.until', now] } } }
  } }]);
}

export async function getAiUsageRecord(accountId, assistantType, periodKey) {
  const key = `${accountId}:${assistantType}:${periodKey}`;
  if (isMongoConnected()) {
    const record = await AiUsage.findOne({ accountId, assistantType, periodKey }).lean();
    if (!record?.leases?.some(l => l.until <= new Date())) return record;
    await reclaimExpiredSlots(accountId, assistantType);
    return AiUsage.findById(key).lean();
  }
  const local = getLocalStore();
  return clone(local.aiUsage[key] || null);
}

/**
 * Atomically reserves 1 AI message slot if (usedCount + reservedCount) < quotaLimit.
 */
export async function reserveAiQuota({ accountId, assistantType, periodKey, quotaLimit, resetAt, lease }) {
  const key = `${accountId}:${assistantType}:${periodKey}`;
  return withResourceLock(`aiusage:${accountId}:${assistantType}`, async () => {
    requireLeaseStorage(lease);
    if (quotaLimit <= 0) {
      return { allowed: false, usedCount: 0, reservedCount: 0, quotaLimit };
    }
    if (isMongoConnected()) {
      // Ensure per-user record exists first (tolerate concurrent E11000 across instances)
      try {
        await AiUsage.updateOne(
          { accountId, assistantType, periodKey },
          {
            $setOnInsert: {
              _id: key,
              accountId,
              assistantType,
              periodKey,
              usedCount: 0,
              reservedCount: 0,
              totalInputTokens: 0,
              totalOutputTokens: 0,
              estimatedCostUsd: 0
            },
            $set: { quotaLimit, resetAt: resetAt || null }
          },
          { upsert: true }
        );
      } catch (err) {
        if (err?.code !== 11000) throw err;
        await AiUsage.updateOne(
          { accountId, assistantType, periodKey },
          { $set: { quotaLimit, resetAt: resetAt || null } }
        );
      }

      // Atomic conditional increment using expression filter
      await reclaimExpiredSlots(accountId, assistantType);
      const updated = await AiUsage.findOneAndUpdate(
        {
          accountId,
          assistantType,
          periodKey,
          $expr: { $lt: [{ $add: ['$usedCount', '$reservedCount'] }, quotaLimit] }
        },
        { $inc: { reservedCount: 1 }, ...(lease && { $push: { leases: lease } }) },
        { new: true, lean: true }
      );
      if (!updated) {
        const current = await AiUsage.findOne({ accountId, assistantType, periodKey }).lean();
        return {
          allowed: false,
          usedCount: current?.usedCount || 0,
          reservedCount: current?.reservedCount || 0,
          quotaLimit
        };
      }
      return {
        allowed: true,
        usedCount: updated.usedCount,
        reservedCount: updated.reservedCount,
        quotaLimit
      };
    }

    const local = getLocalStore();
    if (!local.aiUsage[key]) {
      local.aiUsage[key] = {
        _id: key,
        accountId,
        assistantType,
        periodKey,
        usedCount: 0,
        reservedCount: 0,
        quotaLimit,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        estimatedCostUsd: 0,
        resetAt: resetAt ? new Date(resetAt).toISOString() : null
      };
    }
    const rec = local.aiUsage[key];
    rec.quotaLimit = quotaLimit;
    rec.resetAt = resetAt ? new Date(resetAt).toISOString() : null;
    if ((rec.usedCount + rec.reservedCount) >= quotaLimit) {
      return { allowed: false, usedCount: rec.usedCount, reservedCount: rec.reservedCount, quotaLimit };
    }
    rec.reservedCount += 1;
    await persistLocalStore();
    return { allowed: true, usedCount: rec.usedCount, reservedCount: rec.reservedCount, quotaLimit };
  });
}

export async function commitAiQuota({ accountId, assistantType, periodKey, inputTokens = 0, outputTokens = 0, estimatedCostUsd = 0, lease, session }) {
  const key = `${accountId}:${assistantType}:${periodKey}`;
  return withResourceLock(`aiusage:${accountId}:${assistantType}`, async () => {
    requireLeaseStorage(lease);
    if (isMongoConnected()) {
      return AiUsage.findOneAndUpdate(
        { accountId, assistantType, periodKey, ...reservedSlotFilter(lease, true) },
        {
          ...(lease && { $pull: { leases: { token: lease.token } } }),
          $inc: {
            usedCount: 1,
            reservedCount: -1,
            totalInputTokens: Math.max(0, inputTokens),
            totalOutputTokens: Math.max(0, outputTokens),
            estimatedCostUsd: Math.max(0, estimatedCostUsd)
          }
        },
        { new: true, lean: true, session }
      );
    }
    const local = getLocalStore();
    const rec = local.aiUsage[key];
    if (!rec) return null;
    rec.usedCount += 1;
    rec.reservedCount = Math.max(0, rec.reservedCount - 1);
    rec.totalInputTokens += Math.max(0, inputTokens);
    rec.totalOutputTokens += Math.max(0, outputTokens);
    rec.estimatedCostUsd += Math.max(0, estimatedCostUsd);
    await persistLocalStore();
    return clone(rec);
  });
}

export async function rollbackAiQuota({ accountId, assistantType, periodKey, lease }) {
  const key = `${accountId}:${assistantType}:${periodKey}`;
  return withResourceLock(`aiusage:${accountId}:${assistantType}`, async () => {
    requireLeaseStorage(lease);
    if (isMongoConnected()) {
      return AiUsage.findOneAndUpdate(
        { accountId, assistantType, periodKey, ...reservedSlotFilter(lease, false) },
        { $inc: { reservedCount: -1 }, ...(lease && { $pull: { leases: { token: lease.token } } }) },
        { new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const rec = local.aiUsage[key];
    if (!rec) return null;
    rec.reservedCount = Math.max(0, rec.reservedCount - 1);
    await persistLocalStore();
    return clone(rec);
  });
}

// ============================================================================
// 7. AI CONVERSATIONS
// ============================================================================

export async function getAiConversation(conversationId, accountId) {
  if (!conversationId || !accountId) return null;
  if (isMongoConnected()) {
    return AiConversation.findOne({ conversationId, accountId }).lean();
  }
  const local = getLocalStore();
  const conv = local.aiConversations[conversationId];
  if (!conv || conv.accountId !== accountId) return null;
  if (conv.expiresAt && new Date(conv.expiresAt).getTime() <= Date.now()) return null;
  return clone(conv);
}

export async function listAiConversations(accountId, assistantType = null) {
  if (!accountId) return [];
  if (isMongoConnected()) {
    const q = { accountId };
    if (assistantType) q.assistantType = assistantType;
    return AiConversation.find(q).sort({ updatedAt: -1 }).limit(30).lean();
  }
  const local = getLocalStore();
  const now = Date.now();
  return clone(
    Object.values(local.aiConversations)
      .filter(c => c.accountId === accountId && (!assistantType || c.assistantType === assistantType) && (!c.expiresAt || new Date(c.expiresAt).getTime() > now))
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .slice(0, 30)
  );
}

export async function saveAiConversation(conversation) {
  const now = new Date();
  const id = conversation.conversationId || randomUUID();
  return withResourceLock(`conv:${id}`, async () => {
    if (isMongoConnected()) {
      return AiConversation.findOneAndUpdate(
        { conversationId: id, accountId: conversation.accountId },
        {
          $set: {
            conversationId: id,
            accountId: conversation.accountId,
            assistantType: conversation.assistantType,
            title: conversation.title || 'Conversation',
            messages: (conversation.messages || []).slice(-60),
            contextMeta: conversation.contextMeta || {},
            expiresAt: conversation.expiresAt || null,
            updatedAt: now
          },
          $setOnInsert: { _id: id, createdAt: now }
        },
        { upsert: true, new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = local.aiConversations[id];
    if (existing && existing.accountId !== conversation.accountId) {
      const err = new Error('Forbidden');
      err.status = 403;
      throw err;
    }
    local.aiConversations[id] = {
      _id: id,
      conversationId: id,
      accountId: conversation.accountId,
      assistantType: conversation.assistantType,
      title: conversation.title || 'Conversation',
      messages: (conversation.messages || []).slice(-60),
      contextMeta: conversation.contextMeta || {},
      expiresAt: conversation.expiresAt ? new Date(conversation.expiresAt).toISOString() : null,
      createdAt: existing?.createdAt || now.toISOString(),
      updatedAt: now.toISOString()
    };
    await persistLocalStore();
    return clone(local.aiConversations[id]);
  });
}

export async function deleteAiConversation(conversationId, accountId) {
  if (!conversationId || !accountId) return false;
  if (isMongoConnected()) {
    const res = await AiConversation.deleteOne({ conversationId, accountId });
    return res.deletedCount > 0;
  }
  const local = getLocalStore();
  const existing = local.aiConversations[conversationId];
  if (!existing || existing.accountId !== accountId) return false;
  delete local.aiConversations[conversationId];
  await persistLocalStore();
  return true;
}

// ============================================================================
// 8. INVOICE RECORDS (IMMUTABLE SNAPSHOTS)
// ============================================================================

export async function createInvoiceRecord(invoice) {
  return withResourceLock(`inv:${invoice.orderId}:${invoice.type}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      const existing = await InvoiceRecord.findOne({ orderId: invoice.orderId, type: invoice.type }).lean();
      if (existing) return { created: false, invoice: existing };
      try {
        const created = await InvoiceRecord.create({
          _id: invoice.invoiceNumber,
          ...invoice,
          immutable: true,
          issuedAt: invoice.issuedAt || now
        });
        return { created: true, invoice: created.toObject() };
      } catch (err) {
        if (err.code === 11000) {
          const dup = await InvoiceRecord.findOne({ orderId: invoice.orderId, type: invoice.type }).lean();
          if (dup) return { created: false, invoice: dup };
        }
        throw err;
      }
    }
    const local = getLocalStore();
    const existing = Object.values(local.invoiceRecords).find(i => i.orderId === invoice.orderId && i.type === invoice.type);
    if (existing) return { created: false, invoice: clone(existing) };
    const doc = {
      _id: invoice.invoiceNumber,
      ...invoice,
      immutable: true,
      issuedAt: (invoice.issuedAt || now).toISOString ? (invoice.issuedAt || now).toISOString() : (invoice.issuedAt || now.toISOString()),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    };
    local.invoiceRecords[doc.invoiceNumber] = doc;
    await persistLocalStore();
    return { created: true, invoice: clone(doc) };
  });
}

export async function getInvoiceByNumber(invoiceNumber) {
  if (!invoiceNumber) return null;
  if (isMongoConnected()) {
    return InvoiceRecord.findOne({ invoiceNumber }).lean();
  }
  const local = getLocalStore();
  return clone(local.invoiceRecords[invoiceNumber] || null);
}

export async function getInvoiceByOrderAndType(orderId, type = 'receipt') {
  if (!orderId) return null;
  if (isMongoConnected()) {
    return InvoiceRecord.findOne({ orderId, type }).lean();
  }
  const local = getLocalStore();
  return clone(Object.values(local.invoiceRecords).find(i => i.orderId === orderId && i.type === type) || null);
}

export async function listInvoicesByAccount(accountId) {
  if (!accountId) return [];
  if (isMongoConnected()) {
    return InvoiceRecord.find({ accountId }).sort({ issuedAt: -1 }).lean();
  }
  const local = getLocalStore();
  return clone(
    Object.values(local.invoiceRecords)
      .filter(i => i.accountId === accountId)
      .sort((a, b) => new Date(b.issuedAt) - new Date(a.issuedAt))
  );
}

export async function countInvoicesForPrefix(prefix) {
  if (isMongoConnected()) {
    return InvoiceRecord.countDocuments({ invoiceNumber: { $regex: `^${prefix}` } });
  }
  const local = getLocalStore();
  return Object.keys(local.invoiceRecords).filter(k => k.startsWith(prefix)).length;
}

export async function updateInvoiceStatus(invoiceNumber, status) {
  // Only status transition (e.g. PAID -> REFUNDED) is allowed; financial snapshots stay immutable
  return withResourceLock(`invstat:${invoiceNumber}`, async () => {
    if (isMongoConnected()) {
      return InvoiceRecord.findOneAndUpdate(
        { invoiceNumber },
        { $set: { status, updatedAt: new Date() } },
        { new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = local.invoiceRecords[invoiceNumber];
    if (!existing) return null;
    existing.status = status;
    existing.updatedAt = new Date().toISOString();
    await persistLocalStore();
    return clone(existing);
  });
}

export async function updateInvoiceEmailStatus(invoiceNumber, { emailDeliveryStatus, emailSentAt = null, lastEmailError = null } = {}) {
  // Only email delivery tracking fields are mutable; financial amounts & snapshots remain immutable
  return withResourceLock(`invemail:${invoiceNumber}`, async () => {
    const now = new Date();
    const patch = {
      ...(emailDeliveryStatus ? { emailDeliveryStatus } : {}),
      ...(emailSentAt !== undefined ? { emailSentAt } : {}),
      ...(lastEmailError !== undefined ? { lastEmailError } : {}),
      updatedAt: now
    };
    if (isMongoConnected()) {
      return InvoiceRecord.findOneAndUpdate(
        { invoiceNumber },
        { $set: patch },
        { new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = local.invoiceRecords[invoiceNumber];
    if (!existing) return null;
    Object.assign(existing, {
      ...patch,
      emailSentAt: patch.emailSentAt instanceof Date ? patch.emailSentAt.toISOString() : patch.emailSentAt,
      updatedAt: now.toISOString()
    });
    await persistLocalStore();
    return clone(existing);
  });
}

// ============================================================================
// 9. EMAIL DELIVERY LOGS
// ============================================================================

export async function createEmailDeliveryLog(log) {
  const now = new Date();
  const doc = {
    _id: log.logId || randomUUID(),
    logId: log.logId || `eml-${randomUUID()}`,
    accountId: log.accountId || null,
    recipient: log.recipient,
    templateType: log.templateType,
    relatedEntityId: log.relatedEntityId || null,
    status: log.status || 'queued',
    attempts: log.attempts ?? 0,
    maxAttempts: log.maxAttempts ?? 4,
    nextRetryAt: log.nextRetryAt || null,
    lastError: log.lastError || null,
    messageId: log.messageId || null,
    mode: log.mode || null,
    payloadMeta: log.payloadMeta || {}
  };
  if (isMongoConnected()) {
    const created = await EmailDeliveryLog.create(doc);
    return created.toObject();
  }
  const local = getLocalStore();
  local.emailDeliveryLogs[doc.logId] = {
    ...doc,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString()
  };
  await persistLocalStore();
  return clone(local.emailDeliveryLogs[doc.logId]);
}

export async function updateEmailDeliveryLog(logId, updates) {
  return withResourceLock(`emlog:${logId}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      return EmailDeliveryLog.findOneAndUpdate(
        { logId },
        { $set: { ...updates, updatedAt: now } },
        { new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = local.emailDeliveryLogs[logId];
    if (!existing) return null;
    Object.assign(existing, updates, { updatedAt: now.toISOString() });
    await persistLocalStore();
    return clone(existing);
  });
}

export async function listEmailDeliveryLogs({ accountId = null, status = null, limit = 50 } = {}) {
  if (isMongoConnected()) {
    const q = {};
    if (accountId) q.accountId = accountId;
    if (status) q.status = status;
    return EmailDeliveryLog.find(q).sort({ createdAt: -1 }).limit(limit).lean();
  }
  const local = getLocalStore();
  return clone(
    Object.values(local.emailDeliveryLogs)
      .filter(l => (!accountId || l.accountId === accountId) && (!status || l.status === status))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, limit)
  );
}

export async function listRetryableEmailLogs(now = new Date()) {
  if (isMongoConnected()) {
    return EmailDeliveryLog.find({
      status: { $in: ['failed', 'retrying'] },
      $expr: { $lt: ['$attempts', '$maxAttempts'] },
      $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }]
    }).limit(20).lean();
  }
  const local = getLocalStore();
  const nowMs = now.getTime();
  return clone(
    Object.values(local.emailDeliveryLogs)
      .filter(l =>
        ['failed', 'retrying'].includes(l.status) &&
        l.attempts < l.maxAttempts &&
        (!l.nextRetryAt || new Date(l.nextRetryAt).getTime() <= nowMs)
      )
      .slice(0, 20)
  );
}

// ============================================================================
// 10. LEARNING GOALS & PROGRESS
// ============================================================================

export async function getLearningGoal(accountId) {
  if (!accountId) return null;
  if (isMongoConnected()) {
    return LearningGoal.findOne({ accountId }).lean();
  }
  const local = getLocalStore();
  return clone(local.learningGoals[accountId] || null);
}

export async function upsertLearningGoal(accountId, updates) {
  return withResourceLock(`lgoal:${accountId}`, async () => {
    const now = new Date();
    if (isMongoConnected()) {
      return LearningGoal.findOneAndUpdate(
        { accountId },
        {
          $set: { ...updates, accountId, updatedAt: now },
          $setOnInsert: { _id: accountId, createdAt: now }
        },
        { upsert: true, new: true, lean: true }
      );
    }
    const local = getLocalStore();
    const existing = local.learningGoals[accountId] || { _id: accountId, accountId, createdAt: now.toISOString() };
    local.learningGoals[accountId] = {
      ...existing,
      ...updates,
      accountId,
      updatedAt: now.toISOString()
    };
    await persistLocalStore();
    return clone(local.learningGoals[accountId]);
  });
}

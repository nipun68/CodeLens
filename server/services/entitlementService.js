import { getPlansConfig, resolvePlanBySelection } from '../config/plans.js';
import { getAccount, saasStore } from '../models/index.js';
import {
  getSharedAiQuotaStatus,
  reserveSharedAiQuotaSlot,
  finalizeSharedAiQuotaSlot
} from './aiQuotaService.js';

const ACTIVE_SUB_STATUSES = new Set(['active', 'trialing', 'grace_period']);

/**
 * Computes period key and reset timestamp for configurable quota periods.
 */
export function getQuotaPeriodWindow(period = 'monthly', now = new Date()) {
  const normalized = String(period || 'monthly').toLowerCase();
  if (normalized === 'lifetime') {
    return { period: 'lifetime', periodKey: 'lifetime', resetAt: null };
  }
  if (normalized === 'daily') {
    const day = now.toISOString().slice(0, 10);
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
    return { period: 'daily', periodKey: day, resetAt: next.toISOString() };
  }
  if (normalized === 'yearly') {
    const year = String(now.getUTCFullYear());
    const next = new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1, 0, 0, 0));
    return { period: 'yearly', periodKey: year, resetAt: next.toISOString() };
  }
  // Default: monthly (UTC calendar month)
  const monthKey = now.toISOString().slice(0, 7);
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
  return { period: 'monthly', periodKey: monthKey, resetAt: next.toISOString() };
}

/**
 * Resolves authoritative subscription state combining UserSubscription collection
 * and legacy Account.state.subscription (for demo & Stripe backward compatibility).
 */
export function resolveSubscriptionLifecycle(account, subDoc = null, now = new Date()) {
  const stateSub = account?.state?.subscription || { plan: 'free', status: 'inactive', interval: 'monthly', demo: false };
  const record = subDoc || null;

  // Determine source of truth: UserSubscription doc if present & newer/active, else account.state.subscription
  const effectiveTier = record?.tier || (stateSub.plan === 'pro_max' ? 'pro_max' : stateSub.plan === 'pro' ? 'pro' : 'free');
  const rawStatus = record?.status || stateSub.status || 'inactive';
  const interval = record?.interval || stateSub.interval || 'monthly';
  const provider = record?.provider || (stateSub.demo ? 'demo' : (stateSub.id ? 'stripe' : 'none'));
  const demo = provider === 'demo' || Boolean(stateSub.demo);

  const periodEndMs = record?.currentPeriodEnd
    ? new Date(record.currentPeriodEnd).getTime()
    : (stateSub.currentPeriodEnd ? new Date(stateSub.currentPeriodEnd * (stateSub.currentPeriodEnd < 1e12 ? 1000 : 1)).getTime() : null);
  const graceEndMs = record?.gracePeriodEnd ? new Date(record.gracePeriodEnd).getTime() : null;
  const nowMs = now.getTime();

  let status = rawStatus;
  let isExpired = false;
  let isActive = false;

  if (effectiveTier === 'pro' || effectiveTier === 'pro_max') {
    if (['refunded', 'cancelled', 'expired', 'inactive'].includes(rawStatus)) {
      status = rawStatus;
      isExpired = rawStatus === 'expired';
      isActive = false;
    } else if (periodEndMs && periodEndMs <= nowMs) {
      if (graceEndMs && graceEndMs > nowMs) {
        status = 'grace_period';
        isActive = true;
      } else {
        status = 'expired';
        isExpired = true;
        isActive = false;
      }
    } else if (ACTIVE_SUB_STATUSES.has(rawStatus) || (demo && stateSub.plan === effectiveTier && rawStatus === 'active')) {
      status = rawStatus;
      isActive = true;
    } else if (rawStatus === 'pending') {
      status = 'pending';
      isActive = false;
    }
  } else {
    status = rawStatus === 'refunded' || rawStatus === 'cancelled' || rawStatus === 'pending' ? rawStatus : 'inactive';
    isActive = false;
  }

  // If cancellation at period end is scheduled and period hasn't ended yet, paid tier remains active
  const cancelAtPeriodEnd = Boolean(record?.cancelAtPeriodEnd ?? stateSub.cancelAtPeriodEnd);
  if ((effectiveTier === 'pro' || effectiveTier === 'pro_max') && cancelAtPeriodEnd && periodEndMs && periodEndMs > nowMs && !['refunded', 'expired'].includes(status)) {
    isActive = true;
  }

  const resolvedTier = isActive ? effectiveTier : 'free';
  const planConfig = resolvePlanBySelection(resolvedTier, interval);

  return {
    tier: resolvedTier,
    planId: planConfig.planId,
    planName: planConfig.name,
    status,
    isActive,
    isExpired,
    isPending: status === 'pending',
    isCancelled: status === 'cancelled' || cancelAtPeriodEnd,
    isRefunded: status === 'refunded',
    cancelAtPeriodEnd,
    interval: resolvedTier !== 'free' ? interval : 'forever',
    provider,
    demo,
    currentPeriodStart: record?.currentPeriodStart || null,
    currentPeriodEnd: periodEndMs ? new Date(periodEndMs).toISOString() : null,
    gracePeriodEnd: graceEndMs ? new Date(graceEndMs).toISOString() : null,
    planConfig
  };
}

export async function getSubscriptionStatus(accountOrId) {
  const account = typeof accountOrId === 'string' ? await getAccount(accountOrId) : accountOrId;
  if (!account) return null;
  const subDoc = await saasStore.getUserSubscription(account._id);
  return resolveSubscriptionLifecycle(account, subDoc);
}

export async function getAiQuotaStatus(accountOrId, assistantType = 'shared', options = {}) {
  return getSharedAiQuotaStatus(accountOrId, assistantType, options);
}

export async function buildEntitlementSummary(accountOrId) {
  const account = typeof accountOrId === 'string' ? await getAccount(accountOrId) : accountOrId;
  if (!account) return null;

  const lifecycle = await getSubscriptionStatus(account);
  const sharedQuota = await getSharedAiQuotaStatus(account, 'shared');
  const todayUtc = new Date().toISOString().slice(0, 10);
  const acctUsage = account.state?.usage?.date === todayUtc ? account.state.usage : { date: todayUtc, analyses: 0 };
  const todayReviews = Number(acctUsage.analyses || 0);
  const reviewLimit = Number(lifecycle.planConfig.entitlements.analysesPerDay || 0);
  const snippetCount = Array.isArray(account.state?.snippets) ? account.state.snippets.length : 0;
  const snippetLimit = Number(lifecycle.planConfig.entitlements.maxSnippets || 0);

  return {
    plan: lifecycle.tier,
    planId: lifecycle.planId,
    planName: lifecycle.planName,
    status: lifecycle.status,
    isActive: lifecycle.isActive,
    isExpired: lifecycle.isExpired,
    isPending: lifecycle.isPending,
    isCancelled: lifecycle.isCancelled,
    isRefunded: lifecycle.isRefunded,
    cancelAtPeriodEnd: lifecycle.cancelAtPeriodEnd,
    currentPeriodEnd: lifecycle.currentPeriodEnd,
    gracePeriodEnd: lifecycle.gracePeriodEnd,
    features: lifecycle.planConfig.entitlements,
    aiQuota: {
      shared: sharedQuota,
      interviewer: { ...sharedQuota, assistantType: 'interviewer' },
      mentor: { ...sharedQuota, assistantType: 'mentor' },
      xyz: { ...sharedQuota, assistantType: 'xyz' }
    },
    usage: {
      accountId: account._id,
      aiShared: {
        used: sharedQuota?.used ?? 0,
        limit: sharedQuota?.limit ?? 0,
        remaining: sharedQuota?.remaining ?? 0,
        period: sharedQuota?.period || 'monthly',
        resetAt: sharedQuota?.resetAt || null
      },
      codeReviewsToday: {
        used: todayReviews,
        limit: reviewLimit,
        remaining: Math.max(0, reviewLimit - todayReviews),
        date: todayUtc
      },
      savedSnippets: {
        used: snippetCount,
        limit: snippetLimit,
        remaining: Math.max(0, snippetLimit - snippetCount)
      }
    },
    catalogVersion: getPlansConfig().version
  };
}

export async function canAccessFeature(accountOrId, featureKey) {
  const summary = await buildEntitlementSummary(accountOrId);
  if (!summary) return { allowed: false, plan: 'free', status: 'unauthenticated', reason: 'Account not found.' };
  const val = summary.features[featureKey];
  const allowed = Array.isArray(val) ? val.length > 0 : Boolean(val);
  return {
    allowed,
    plan: summary.plan,
    status: summary.status,
    features: summary.features,
    reason: allowed ? null : `Feature "${featureKey}" requires an active CodeLens Pro subscription.`
  };
}

export async function requireFeatureEntitlement(accountOrId, featureKey, requiredPlan = 'pro') {
  const access = await canAccessFeature(accountOrId, featureKey);
  if (!access.allowed) {
    throw Object.assign(
      new Error(access.reason || `Upgrade to CodeLens ${requiredPlan === 'pro_max' ? 'Pro Max' : 'Pro'} to unlock this feature.`),
      {
        status: 403,
        code: 'FEATURE_LOCKED',
        feature: featureKey,
        currentPlan: access.plan || 'free',
        subscriptionStatus: access.status || 'inactive',
        requiredPlan,
        upgradeUrl: '/#subscription',
        expose: true
      }
    );
  }
  return access;
}

/**
 * Atomically reserves 1 shared AI interaction slot before calling Azure AI Foundry.
 */
export async function reserveAiQuotaSlot(accountOrId, assistantType = 'mentor', options = {}) {
  return reserveSharedAiQuotaSlot(accountOrId, assistantType, options);
}

export async function finalizeAiQuotaSlot(reservation, meta = {}) {
  return finalizeSharedAiQuotaSlot(reservation, meta);
}

export default {
  getQuotaPeriodWindow,
  resolveSubscriptionLifecycle,
  getSubscriptionStatus,
  getAiQuotaStatus,
  buildEntitlementSummary,
  canAccessFeature,
  requireFeatureEntitlement,
  reserveAiQuotaSlot,
  finalizeAiQuotaSlot
};

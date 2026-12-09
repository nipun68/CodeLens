import { getQuotaPolicyForTier, resolvePlanBySelection } from '../config/plans.js';
import { getAiConfig } from '../config/aiConfig.js';
import { getAccount, saasStore } from '../models/index.js';
import { getQuotaPeriodWindow } from './entitlementService.js';

export const SHARED_QUOTA_KEY = 'shared';
const VALID_ASSISTANT_TYPES = new Set(['xyz', 'mentor', 'interviewer']);
const idempotentReservationCache = new Map();
const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;

function pruneIdempotencyCache(nowMs = Date.now()) {
  if (idempotentReservationCache.size <= 500) return;
  for (const [k, v] of idempotentReservationCache.entries()) {
    if (v.expiresAt <= nowMs) idempotentReservationCache.delete(k);
  }
}

function formatPlanDisplayName(tier) {
  if (tier === 'pro_max') return 'CodeLens Pro Max';
  if (tier === 'pro') return 'CodeLens Pro';
  return 'Free';
}

async function resolveAccountAndPolicy(accountOrId) {
  const account = typeof accountOrId === 'string' ? await getAccount(accountOrId) : accountOrId;
  if (!account) return null;

  const { getSubscriptionStatus } = await import('./entitlementService.js');
  const lifecycle = await getSubscriptionStatus(account);
  const policy = getQuotaPolicyForTier(lifecycle.tier);

  return { account, lifecycle, policy };
}

/**
 * Returns authoritative server-side shared AI quota status across all AI assistants (XYZ & AI Mentor).
 */
export async function getSharedAiQuotaStatus(accountOrId, requestedAssistant = 'shared', { now = new Date() } = {}) {
  const resolved = await resolveAccountAndPolicy(accountOrId);
  if (!resolved) return null;

  const { account, lifecycle, policy } = resolved;
  const { period, periodKey, resetAt } = getQuotaPeriodWindow(policy.period, now);
  const record = await saasStore.getAiUsageRecord(account._id, SHARED_QUOTA_KEY, periodKey);

  const used = record?.usedCount || 0;
  const reserved = record?.reservedCount || 0;
  const limit = policy.limit;
  const remaining = Math.max(0, limit - used - reserved);

  return {
    shared: true,
    assistantType: VALID_ASSISTANT_TYPES.has(requestedAssistant) ? requestedAssistant : SHARED_QUOTA_KEY,
    scope: 'all_ai_assistants',
    coveredAssistants: [...VALID_ASSISTANT_TYPES],
    tier: lifecycle.tier,
    planId: lifecycle.planId,
    limit,
    period,
    periodKey,
    used,
    reserved,
    remaining,
    exhausted: remaining <= 0,
    resetAt,
    totalInputTokens: record?.totalInputTokens || 0,
    totalOutputTokens: record?.totalOutputTokens || 0
  };
}

/**
 * Atomically reserves 1 shared AI interaction slot across XYZ and AI Mentor before calling Azure AI Foundry.
 */
export async function reserveSharedAiQuotaSlot(accountOrId, assistantType = 'mentor', { now = new Date(), clientRequestId = null, lease } = {}) {
  const resolved = await resolveAccountAndPolicy(accountOrId);
  if (!resolved) {
    throw Object.assign(new Error('Please sign in or refresh your session.'), { status: 401, expose: true });
  }

  const normalizedAssistant = VALID_ASSISTANT_TYPES.has(assistantType) ? assistantType : 'mentor';
  const { account, lifecycle, policy } = resolved;
  const { period, periodKey, resetAt } = getQuotaPeriodWindow(policy.period, now);

  if (clientRequestId) {
    const dedupeKey = `${account._id}:${normalizedAssistant}:${String(clientRequestId)}`;
    const existing = idempotentReservationCache.get(dedupeKey);
    if (existing && existing.expiresAt > Date.now()) {
      return {
        ...existing.reservation,
        deduplicated: true,
        cachedResponse: existing.response || null
      };
    }
  }

  const res = await saasStore.reserveAiQuota({
    accountId: account._id,
    assistantType: SHARED_QUOTA_KEY,
    periodKey,
    quotaLimit: policy.limit,
    resetAt, lease
  });

  if (!res.allowed) {
    const planLabel = formatPlanDisplayName(lifecycle.tier);
    const upgradeHint = lifecycle.tier === 'free'
      ? `You have reached your Free plan limit of ${policy.limit} shared AI interactions across LensAI and AI Mentor (${period}). Upgrade to CodeLens Pro for higher allowances.`
      : `You have reached your ${planLabel} limit of ${policy.limit} shared AI interactions (${period}).`;
    const err = new Error(upgradeHint);
    err.status = 429;
    err.code = 'AI_QUOTA_EXHAUSTED';
    err.expose = true;
    err.quota = {
      shared: true,
      assistantType: normalizedAssistant,
      tier: lifecycle.tier,
      limit: policy.limit,
      period,
      periodKey,
      used: res.usedCount,
      remaining: 0,
      exhausted: true,
      resetAt
    };
    throw err;
  }

  const reservation = {
    accountId: account._id,
    quotaKey: SHARED_QUOTA_KEY,
    assistantType: normalizedAssistant,
    period,
    periodKey,
    quotaLimit: policy.limit,
    resetAt,
    tier: lifecycle.tier,
    lease,
    clientRequestId: clientRequestId || null
  };

  if (clientRequestId) {
    pruneIdempotencyCache();
    idempotentReservationCache.set(`${account._id}:${normalizedAssistant}:${String(clientRequestId)}`, {
      reservation,
      response: null,
      expiresAt: Date.now() + IDEMPOTENCY_TTL_MS
    });
  }

  return reservation;
}

export function recordIdempotentAiResponse(reservation, responsePayload) {
  if (!reservation?.clientRequestId || !responsePayload) return;
  const dedupeKey = `${reservation.accountId}:${reservation.assistantType}:${String(reservation.clientRequestId)}`;
  idempotentReservationCache.set(dedupeKey, {
    reservation,
    response: responsePayload,
    expiresAt: Date.now() + IDEMPOTENCY_TTL_MS
  });
}

export async function finalizeSharedAiQuotaSlot(reservation, { success, inputTokens = 0, outputTokens = 0, estimatedCostUsd = 0, session } = {}) {
  if (!reservation || reservation.deduplicated) return null;
  const aiCfg = getAiConfig();
  const key = reservation.quotaKey || SHARED_QUOTA_KEY;

  // A leased interaction is billable only alongside its persisted result.
  if (success || (!reservation.lease && aiCfg.countFailedUsage)) {
    return saasStore.commitAiQuota({
      accountId: reservation.accountId,
      assistantType: key,
      periodKey: reservation.periodKey,
      inputTokens,
      outputTokens,
      estimatedCostUsd, lease: reservation.lease, session
    });
  }

  if (reservation.clientRequestId) {
    idempotentReservationCache.delete(`${reservation.accountId}:${reservation.assistantType}:${String(reservation.clientRequestId)}`);
  }

  return saasStore.rollbackAiQuota({
    accountId: reservation.accountId,
    assistantType: key,
    periodKey: reservation.periodKey, lease: reservation.lease
  });
}

export default {
  SHARED_QUOTA_KEY,
  getSharedAiQuotaStatus,
  reserveSharedAiQuotaSlot,
  recordIdempotentAiResponse,
  finalizeSharedAiQuotaSlot
};

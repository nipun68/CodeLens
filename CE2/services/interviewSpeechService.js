import { getSpeechConfig, getSpeechDiagnostics } from '../config/speechConfig.js';
import { saasStore } from '../models/index.js';
import { getQuotaPeriodWindow, getSubscriptionStatus } from './entitlementService.js';
import { cleanInterviewText } from './interviewAssessment.js';
import { getCodingProblemById } from './interviewCodingProblems.js';
import { AzureSpeechProvider, INTERVIEW_VOICES, resolveVoice } from './speechProvider.js';

const SPEECH_ASSISTANT_KEY = 'speech';
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_AUDIO_CACHE = 40;
const PREVIEW_TEXT = "Hello, I'm your CodeLens AI interviewer. Let's walk through your technical approach step by step.";
const audioCache = new Map();
const tokenDedupeCache = new Map();

function pruneCache(map, maxEntries) {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (v.expiresAt <= now) map.delete(k);
  }
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
}

export function clearSpeechCaches() {
  audioCache.clear();
  tokenDedupeCache.clear();
}

export async function getSpeechQuotaPolicy(account, env = process.env) {
  const cfg = getSpeechConfig(env);
  const sub = await getSubscriptionStatus(account);
  const period = sub.tier === 'pro_max'
    ? (sub.planConfig.aiQuota?.shared?.period || 'monthly')
    : sub.tier === 'pro'
      ? (sub.planConfig.aiQuota?.shared?.period || 'monthly')
      : 'monthly';
  const limit = !sub.planConfig.entitlements.interviewPrepAdvanced
    ? 0
    : sub.tier === 'pro_max'
      ? cfg.proMaxQuota
      : cfg.proQuota;
  return { tier: sub.tier, period, limit };
}

export async function getSpeechQuotaStatus(account, { now = new Date(), env = process.env } = {}) {
  const policy = await getSpeechQuotaPolicy(account, env);
  const { period, periodKey, resetAt } = getQuotaPeriodWindow(policy.period, now);
  const record = await saasStore.getAiUsageRecord(account._id, SPEECH_ASSISTANT_KEY, periodKey);
  const used = record?.usedCount || 0;
  const reserved = record?.reservedCount || 0;
  const remaining = Math.max(0, policy.limit - used - reserved);
  return {
    assistantType: SPEECH_ASSISTANT_KEY,
    tier: policy.tier,
    limit: policy.limit,
    period,
    periodKey,
    used,
    reserved,
    remaining,
    exhausted: remaining <= 0,
    resetAt
  };
}

async function withSpeechQuota(account, fn, { env = process.env } = {}) {
  const policy = await getSpeechQuotaPolicy(account, env);
  if (policy.limit <= 0) {
    throw Object.assign(new Error('Voice interviews require an active Pro or Pro Max plan.'), {
      status: 403, code: 'FEATURE_LOCKED', expose: true
    });
  }
  const { period, periodKey, resetAt } = getQuotaPeriodWindow(policy.period, new Date());
  const res = await saasStore.reserveAiQuota({
    accountId: account._id,
    assistantType: SPEECH_ASSISTANT_KEY,
    periodKey,
    quotaLimit: policy.limit,
    resetAt
  });
  if (!res.allowed) {
    throw Object.assign(new Error(`Monthly speech allowance reached (${policy.limit} voice operations for ${period}). Continue in text mode.`), {
      status: 429, code: 'SPEECH_QUOTA_EXHAUSTED', expose: true
    });
  }
  try {
    const out = await fn();
    await saasStore.commitAiQuota({ accountId: account._id, assistantType: SPEECH_ASSISTANT_KEY, periodKey });
    return out;
  } catch (err) {
    await saasStore.rollbackAiQuota({ accountId: account._id, assistantType: SPEECH_ASSISTANT_KEY, periodKey });
    throw err;
  }
}

export function buildSpokenTurnText(turn) {
  if (!turn) return '';
  if (turn.kind === 'coding') {
    const problem = getCodingProblemById(turn.problemId);
    if (!problem) return cleanInterviewText(turn.prompt).slice(0, 1500);
    return cleanInterviewText(
      `Here is your ${turn.difficulty} ${turn.topic} coding challenge: ${problem.title}. ${problem.description} Use the code editor to run public tests and submit your solution when ready.`
    ).slice(0, 1500);
  }
  return cleanInterviewText(turn.prompt).slice(0, 1500);
}

export async function getSpeechStatusSummary(account, { env = process.env } = {}) {
  const cfg = getSpeechConfig(env);
  const diagnostics = getSpeechDiagnostics(env);
  const quota = account ? await getSpeechQuotaStatus(account, { env }) : null;
  const defaultVoiceId = INTERVIEW_VOICES.some(v => v.id === cfg.defaultVoice)
    ? cfg.defaultVoice
    : INTERVIEW_VOICES[0].id;
  return {
    ...diagnostics,
    defaultVoiceId,
    voices: INTERVIEW_VOICES,
    quota
  };
}

export async function issueSessionSpeechToken(account, session, { idempotencyKey = null, provider = new AzureSpeechProvider(), signal } = {}) {
  const dedupeKey = idempotencyKey ? `${account._id}:${session._id}:${idempotencyKey}` : null;
  if (dedupeKey) {
    const cached = tokenDedupeCache.get(dedupeKey);
    if (cached && cached.expiresAt > Date.now()) {
      const quota = await getSpeechQuotaStatus(account, { env: provider.env });
      return { ...cached.payload, quota, deduplicated: true };
    }
  }
  const tokenInfo = await withSpeechQuota(account, () => provider.issueToken({ signal }), { env: provider.env });
  if (dedupeKey) {
    pruneCache(tokenDedupeCache, MAX_AUDIO_CACHE);
    tokenDedupeCache.set(dedupeKey, { payload: tokenInfo, expiresAt: Date.now() + 60000 });
  }
  const quota = await getSpeechQuotaStatus(account, { env: provider.env });
  return { ...tokenInfo, quota };
}

export async function synthesizeVoicePreview(account, voiceId, { provider = new AzureSpeechProvider(), signal } = {}) {
  const voice = resolveVoice(voiceId);
  const cacheKey = `preview:${voice.id}`;
  const cached = audioCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { audioBuffer: cached.audioBuffer, contentType: cached.contentType, voiceId: voice.id, latencyMs: 0, cached: true };
  }
  const result = await withSpeechQuota(
    account,
    () => provider.synthesizeSpeech({ text: PREVIEW_TEXT, voiceId: voice.id, signal }),
    { env: provider.env }
  );
  pruneCache(audioCache, MAX_AUDIO_CACHE);
  audioCache.set(cacheKey, { audioBuffer: result.audioBuffer, contentType: result.contentType, expiresAt: Date.now() + CACHE_TTL_MS });
  return { ...result, cached: false };
}

export async function synthesizeTurnSpeech(account, session, turn, voiceId, { provider = new AzureSpeechProvider(), signal } = {}) {
  const voice = resolveVoice(voiceId);
  const text = buildSpokenTurnText(turn);
  if (!text) {
    throw Object.assign(new Error('No active prompt available to speak.'), { status: 409, code: 'INTERVIEW_CONFLICT', expose: true });
  }
  const cacheKey = `${account._id}:${session._id}:${turn._id}:${voice.id}`;
  const cached = audioCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { audioBuffer: cached.audioBuffer, contentType: cached.contentType, voiceId: voice.id, latencyMs: 0, cached: true };
  }
  const result = await withSpeechQuota(
    account,
    () => provider.synthesizeSpeech({ text, voiceId: voice.id, signal }),
    { env: provider.env }
  );
  pruneCache(audioCache, MAX_AUDIO_CACHE);
  audioCache.set(cacheKey, { audioBuffer: result.audioBuffer, contentType: result.contentType, expiresAt: Date.now() + CACHE_TTL_MS });
  return { ...result, cached: false };
}

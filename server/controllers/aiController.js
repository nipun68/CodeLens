import { getAccount } from '../models/index.js';
import { getAiConfig, getAiDiagnostics } from '../config/aiConfig.js';
import { getAiTelemetrySummary, resolveFoundryRequest } from '../services/aiService.js';
import { getTelemetryStatus } from '../services/telemetryService.js';
import { buildEntitlementSummary, getAiQuotaStatus } from '../services/entitlementService.js';
import {
  retrieveGroundedKnowledge,
  getRagStatusSnapshot,
  checkRagHealth
} from '../services/rag/index.js';
import {
  chatWithXyz,
  chatWithMentor,
  runWorkspaceAiAssist,
  getUserConversations,
  getUserConversation,
  removeUserConversation
} from '../services/aiAssistantService.js';
import {
  getOrInitCareerGoal,
  updateCareerGoalSelection,
  submitSkillAssessment,
  toggleCareerObjective
} from '../services/careerGoalService.js';

function resolveSafeApiMode(cfg) {
  if (!cfg.configured || !cfg.endpointValid || !cfg.deploymentValid) return cfg.apiMode;
  try {
    return resolveFoundryRequest(cfg).mode;
  } catch {
    return cfg.apiMode;
  }
}

export const getAiStatus = async (req, res, next) => {
  try {
    const cfg = getAiConfig();
    const diagnostics = getAiDiagnostics();
    const account = req.accountId ? await getAccount(req.accountId) : null;
    const entitlements = account ? await buildEntitlementSummary(account) : null;
    res.json({
      enabled: diagnostics.enabled,
      configured: diagnostics.configured,
      endpointValid: diagnostics.endpointValid,
      deploymentValid: diagnostics.deploymentValid,
      endpointHost: diagnostics.endpointHost,
      modelDeployment: diagnostics.modelDeployment,
      resolvedApiMode: resolveSafeApiMode(cfg),
      maxInputTokens: diagnostics.maxInputTokens,
      maxOutputTokens: diagnostics.maxOutputTokens,
      monitoring: getTelemetryStatus(),
      rag: getRagStatusSnapshot(),
      entitlements
    });
  } catch (err) {
    next(err);
  }
};

export const getAiHealth = async (req, res, next) => {
  try {
    const cfg = getAiConfig();
    const diagnostics = getAiDiagnostics();
    let resolvedApiMode = diagnostics.apiMode;
    let routeValid = false;
    let routeError = null;

    if (cfg.configured) {
      try {
        resolvedApiMode = resolveFoundryRequest(cfg).mode;
        routeValid = true;
      } catch (err) {
        routeError = err.code || 'AI_NOT_CONFIGURED';
      }
    }

    const ok = Boolean(diagnostics.enabled && diagnostics.configured && diagnostics.endpointValid && diagnostics.deploymentValid && routeValid);
    res.status(ok ? 200 : 503).json({
      ok,
      status: !diagnostics.enabled ? 'disabled' : ok ? 'ready' : 'misconfigured',
      ...diagnostics,
      resolvedApiMode,
      routeError,
      telemetry: getAiTelemetrySummary(),
      monitoring: getTelemetryStatus(),
      rag: getRagStatusSnapshot(),
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    next(err);
  }
};

export const getRagStatus = async (_req, res, next) => {
  try {
    res.json(getRagStatusSnapshot());
  } catch (err) {
    next(err);
  }
};

export const getRagHealth = async (_req, res, next) => {
  try {
    const health = await checkRagHealth({ probeIndex: true });
    res.status(health.ok ? 200 : 503).json(health);
  } catch (err) {
    next(err);
  }
};

export const postRagSearch = async (req, res, next) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const account = await getAccount(req.accountId);
    if (!account) return res.status(401).json({ error: 'Session required.' });

    const result = await retrieveGroundedKnowledge({
      query: req.body?.query,
      topK: req.body?.topK || null,
      searchMode: req.body?.searchMode || req.query?.mode || 'hybrid',
      assistantType: 'search',
      strict: true,
      signal: controller.signal
    });

    res.json({
      success: true,
      query: result.chunks?.[0] ? req.body.query.trim() : String(req.body?.query || '').trim(),
      searchMode: result.searchMode || 'hybrid',
      semanticApplied: Boolean(result.semanticApplied),
      semanticFallbackUsed: Boolean(result.semanticFallbackUsed),
      totalResults: result.formattedResults?.length || 0,
      results: result.formattedResults || [],
      sources: result.sources || []
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    next(err);
  }
};

export const getEntitlements = async (req, res, next) => {
  try {
    const account = await getAccount(req.accountId);
    if (!account) return res.status(401).json({ error: 'Your session expired.' });
    const summary = await buildEntitlementSummary(account);
    res.json(summary);
  } catch (err) {
    next(err);
  }
};

export const postXyzChat = async (req, res, next) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  try {
    const account = await getAccount(req.accountId);
    if (!account) return res.status(401).json({ error: 'Session required.' });
    const result = await chatWithXyz({
      account,
      conversationId: req.body.conversationId || null,
      message: req.body.message,
      clientRequestId: req.get('idempotency-key') || req.body.clientRequestId || null,
      signal: controller.signal
    });
    res.json(result);

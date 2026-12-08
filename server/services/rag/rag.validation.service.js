/**
 * RAG Input Validation & Health Verification Service
 */
import { getRagConfig, getRagDiagnostics, validateRagConfig } from '../../config/ragConfig.js';
import { estimateTokens } from '../aiService.js';
import { getSharedRagClient } from './rag.client.js';

export const MAX_RAG_QUERY_CHARS = 1500;

export function validateSearchQuery(query) {
  if (typeof query !== 'string' || !query.trim()) {
    throw Object.assign(new Error('Search query must be a non-empty string.'), {
      status: 400,
      code: 'INVALID_SEARCH_QUERY',
      expose: true
    });
  }
  const clean = query.trim().replace(/\s+/g, ' ');
  if (clean.length > MAX_RAG_QUERY_CHARS) {
    throw Object.assign(new Error(`Search query exceeds ${MAX_RAG_QUERY_CHARS} characters.`), {
      status: 400,
      code: 'RAG_QUERY_TOO_LARGE',
      expose: true
    });
  }
  return clean;
}

export function getRagStatusSnapshot({ env = process.env } = {}) {
  const diag = getRagDiagnostics(env);
  return {
    enabled: diag.enabled,
    configured: diag.configured,
    valid: diag.valid,
    status: !diag.enabled ? 'disabled' : diag.configured ? 'ready' : 'misconfigured',
    indexName: diag.indexName,
    embeddingDeployment: diag.embeddingDeployment,
    chatDeployment: diag.chatDeployment,
    expectedDimensions: diag.expectedDimensions,
    searchAuthMode: diag.searchAuthMode,
    openaiAuthMode: diag.openaiAuthMode,
    useSemantic: diag.useSemantic,
    topK: diag.topK,
    scoreThreshold: diag.scoreThreshold,
    maxContextTokens: diag.maxContextTokens,
    missingOrInvalid: diag.missingOrInvalid
  };
}

export async function checkRagHealth({ env = process.env, fetchImpl = null, tokenProvider = null, probeIndex = true } = {}) {
  const validation = validateRagConfig(env);
  const status = getRagStatusSnapshot({ env });

  if (!validation.enabled) {
    return {
      ok: false,
      ...status,
      reason: 'disabled',
      timestamp: new Date().toISOString()
    };
  }
  if (!validation.valid) {
    return {
      ok: false,
      ...status,
      reason: 'misconfigured',
      timestamp: new Date().toISOString()
    };
  }
  if (!probeIndex) {
    return {
      ok: true,
      ...status,
      reason: 'configured',
      timestamp: new Date().toISOString()
    };
  }

  const startMs = Date.now();
  try {
    const client = getSharedRagClient({ env, fetchImpl, tokenProvider });
    const indexInfo = await client.inspectIndex();
    return {
      ok: true,
      ...status,
      reason: 'connected',
      indexReachable: true,
      indexFieldCount: indexInfo.fieldCount,
      semanticSupportedOnIndex: indexInfo.hasSemantic,
      probeLatencyMs: Date.now() - startMs,
      timestamp: new Date().toISOString()
    };
  } catch (err) {
    return {
      ok: false,
      ...status,
      status: 'degraded',
      reason: err.code || 'RAG_UNREACHABLE',
      indexReachable: false,
      probeLatencyMs: Date.now() - startMs,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Read-only audit of Azure AI Search index records (title, chunk_id, parent_id, token sizing, duplicates).
 * Performs zero mutations on the index or indexer.
 */
export async function auditRagIndex({
  pageSize = 100,
  expectedRecords = 32,
  env = process.env,
  client = null,
  fetchImpl = null,
  tokenProvider = null,
  signal = null
} = {}) {
  const cfg = getRagConfig(env);
  if (!cfg.enabled || !cfg.configured) {
    return {
      ok: false,

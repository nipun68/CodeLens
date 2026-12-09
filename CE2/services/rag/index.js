/**
 * Shared CodeLens RAG Orchestrator
 * Coordinates query validation, embedding generation, hybrid Azure AI Search retrieval,
 * prompt-safe context construction, citations, structured logs, and Application Insights telemetry.
 */
import { randomUUID } from 'node:crypto';
import { getRagConfig } from '../../config/ragConfig.js';
import { telemetryService as defaultTelemetry } from '../telemetryService.js';
import { getSharedRagClient } from './rag.client.js';
import { generateQueryEmbedding } from './rag.embedding.service.js';
import { deduplicateChunks, normalizeRetrievedChunk } from './rag.retrieval.service.js';
import { buildCompactRagContext } from './rag.context.service.js';
import { extractPublicCitations, validateAnswerCitations, formatSearchApiResults } from './rag.citation.service.js';
import { validateSearchQuery, getRagStatusSnapshot, checkRagHealth, auditRagIndex } from './rag.validation.service.js';

function emitRagLog({
  logger = console,
  telemetry = defaultTelemetry,
  env = process.env,
  event,
  requestId,
  assistantType = 'shared',
  level = 'info',
  resultCount = 0,
  retrievalLatencyMs = 0,
  embeddingLatencyMs = 0,
  llmLatencyMs = null,
  errorCategory = null,
  status = 'ok'
}) {
  const payload = {
    event,
    timestamp: new Date().toISOString(),
    requestId,
    assistantType,
    resultCount,
    retrievalLatencyMs,
    embeddingLatencyMs,
    ...(llmLatencyMs !== null ? { llmLatencyMs } : {}),
    ...(errorCategory ? { errorCategory } : {}),
    status
  };

  if (env.NODE_ENV !== 'test') {
    const fn = level === 'error' ? logger.error : level === 'warn' ? logger.warn : logger.info;
    fn?.(JSON.stringify(payload));
  }

  telemetry?.trackRagEvent?.({
    requestId,
    event,
    assistantType,
    status,
    resultCount,
    retrievalLatencyMs,
    embeddingLatencyMs,
    errorCategory
  });
}

export function logRagGenerationOutcome({
  requestId,
  assistantType,
  success,
  llmLatencyMs = 0,
  resultCount = 0,
  errorCategory = null,
  env = process.env,
  logger = console,
  telemetry = defaultTelemetry
}) {
  emitRagLog({
    logger,
    telemetry,
    env,
    event: success ? 'RAG_GENERATION_SUCCESS' : 'RAG_GENERATION_FAILED',
    level: success ? 'info' : 'error',
    requestId,
    assistantType,
    resultCount,
    llmLatencyMs,
    errorCategory: success ? null : (errorCategory || 'generation_error'),
    status: success ? 'ok' : 'error'
  });
}

/**
 * Shared retrieval pipeline consumed by XYZ AI Assistant, AI Mentor, and /api/rag/search.
 * Throws only when strict=true; for assistant chats defaults to graceful fallback metadata so
 * existing chat routes continue operating when search is disabled/unavailable.
 */
export async function retrieveGroundedKnowledge({
  query,
  assistantType = 'shared',
  topK = null,
  scoreThreshold = undefined,
  searchMode = 'hybrid',
  requestId = randomUUID(),
  signal = null,
  strict = false,
  env = process.env,
  fetchImpl = null,
  tokenProvider = null,
  logger = console,
  telemetry = defaultTelemetry
} = {}) {
  const cfg = getRagConfig(env);

  if (!cfg.enabled) {
    return {
      requestId,
      enabled: false,
      configured: false,
      attempted: false,
      used: false,
      empty: true,
      errorCode: null,
      contextText: '',
      chunks: [],
      sources: [],
      retrievalLatencyMs: 0,
      embeddingLatencyMs: 0
    };
  }

  if (!cfg.configured) {
    const err = Object.assign(new Error('Azure AI Search RAG is not configured on the server.'), {
      status: 503,
      code: 'RAG_NOT_CONFIGURED',
      category: 'not_configured',
      expose: true
    });
    if (strict) throw err;
    return {
      requestId,
      enabled: true,
      configured: false,
      attempted: false,
      used: false,
      empty: true,
      errorCode: err.code,
      contextText: '',
      chunks: [],
      sources: [],
      retrievalLatencyMs: 0,
      embeddingLatencyMs: 0
    };
  }

  const cleanQuery = validateSearchQuery(query);
  const effectiveTopK = Math.min(20, Math.max(1, Number(topK || cfg.topK) || cfg.topK));
  const effectiveThreshold = scoreThreshold !== undefined ? scoreThreshold : cfg.scoreThreshold;

  emitRagLog({
    logger,
    telemetry,
    env,
    event: 'RAG_REQUEST_STARTED',
    requestId,
    assistantType,
    status: 'started'
  });

  const normalizedMode = ['hybrid', 'vector', 'keyword'].includes(String(searchMode || '').toLowerCase())
    ? String(searchMode).toLowerCase()
    : 'hybrid';
  const ragClient = getSharedRagClient({ env, fetchImpl, tokenProvider });

  let embResult = { embedding: null, latencyMs: 0, cached: false };
  if (normalizedMode !== 'keyword') {
    try {
      embResult = await generateQueryEmbedding(cleanQuery, {
        env,
        client: ragClient,
        fetchImpl,
        tokenProvider,
        signal
      });
      emitRagLog({
        logger,
        telemetry,
        env,
        event: 'RAG_EMBEDDING_SUCCESS',
        requestId,
        assistantType,
        embeddingLatencyMs: embResult.latencyMs,
        status: 'ok'
      });
    } catch (err) {
      emitRagLog({
        logger,
        telemetry,
        env,
        event: 'RAG_EMBEDDING_FAILED',
        level: 'warn',
        requestId,
        assistantType,
        errorCategory: err.category || err.code || 'embedding_error',
        status: 'error'
      });
      if (strict) throw err;
      return {
        requestId,
        enabled: true,
        configured: true,
        attempted: true,
        used: false,
        empty: true,
        searchMode: normalizedMode,
        errorCode: err.code || 'RAG_EMBEDDING_FAILED',
        contextText: '',
        chunks: [],
        sources: [],
        retrievalLatencyMs: 0,
        embeddingLatencyMs: 0
      };
    }
  }

  const searchStartMs = Date.now();
  let rawDocs = [];
  let retrievalLatencyMs = 0;
  let searchMeta = { searchMode: normalizedMode, semanticApplied: false, semanticFallbackUsed: false };
  try {
    const selectFields = [
      cfg.fields.idField,
      cfg.fields.parentIdField,
      cfg.fields.titleField,
      cfg.fields.contentField
    ].filter(Boolean);

    const rawResponse = await ragClient.searchDocuments({
      searchText: cleanQuery,
      vector: embResult.embedding,
      topK: effectiveTopK,
      selectFields,
      useSemantic: cfg.useSemantic,
      searchMode: normalizedMode,
      signal
    });
    retrievalLatencyMs = Date.now() - searchStartMs;
    rawDocs = Array.isArray(rawResponse?.value) ? rawResponse.value : [];
    if (rawResponse?._ragMeta) searchMeta = rawResponse._ragMeta;
  } catch (err) {
    retrievalLatencyMs = Date.now() - searchStartMs;
    emitRagLog({
      logger,
      telemetry,
      env,
      event: 'RAG_SEARCH_FAILED',
      level: 'warn',
      requestId,
      assistantType,
      retrievalLatencyMs,
      embeddingLatencyMs: embResult.latencyMs,
      errorCategory: err.category || err.code || 'search_error',
      status: 'error'
    });
    if (strict) throw err;
    return {
      requestId,
      enabled: true,
      configured: true,
      attempted: true,
      used: false,
      empty: true,
      errorCode: err.code || 'RAG_SEARCH_FAILED',
      contextText: '',
      chunks: [],
      sources: [],
      retrievalLatencyMs,
      embeddingLatencyMs: embResult.latencyMs
    };
  }

  let normalized = rawDocs
    .map(doc => normalizeRetrievedChunk(doc, cfg.fields))
    .filter(c => c.content.length > 0);

  if (effectiveThreshold !== null && effectiveThreshold !== undefined && Number.isFinite(Number(effectiveThreshold))) {
    const cutoff = Number(effectiveThreshold);
    normalized = normalized.filter(c => (c.rerankerScore !== null ? c.rerankerScore : c.score) >= cutoff);
  }

  normalized.sort((a, b) => {
    const scoreA = a.rerankerScore !== null ? a.rerankerScore : a.score;
    const scoreB = b.rerankerScore !== null ? b.rerankerScore : b.score;
    return scoreB - scoreA;
  });

  const deduplicated = deduplicateChunks(normalized).slice(0, effectiveTopK);

  if (deduplicated.length === 0) {
    emitRagLog({
      logger,
      telemetry,
      env,
      event: 'RAG_SEARCH_EMPTY',
      requestId,
      assistantType,
      resultCount: 0,
      retrievalLatencyMs,
      embeddingLatencyMs: embResult.latencyMs,
      status: 'empty'
    });
    return {
      requestId,
      enabled: true,
      configured: true,
      attempted: true,
      used: false,
      empty: true,
      searchMode: searchMeta.searchMode,
      semanticApplied: searchMeta.semanticApplied,
      semanticFallbackUsed: searchMeta.semanticFallbackUsed,
      errorCode: null,
      contextText: '',
      chunks: [],
      sources: [],
      retrievalLatencyMs,
      embeddingLatencyMs: embResult.latencyMs
    };
  }

  emitRagLog({
    logger,
    telemetry,
    env,
    event: 'RAG_SEARCH_SUCCESS',
    requestId,
    assistantType,
    resultCount: deduplicated.length,
    retrievalLatencyMs,
    embeddingLatencyMs: embResult.latencyMs,
    status: 'ok'
  });

  const built = buildCompactRagContext(deduplicated, { env });
  const sources = extractPublicCitations(built.includedChunks);

  emitRagLog({
    logger,
    telemetry,
    env,
    event: 'RAG_CONTEXT_BUILT',
    requestId,
    assistantType,
    resultCount: built.includedChunks.length,
    retrievalLatencyMs,
    embeddingLatencyMs: embResult.latencyMs,
    status: 'ok'
  });

  return {
    requestId,
    enabled: true,
    configured: true,
    attempted: true,
    used: built.includedChunks.length > 0,
    empty: built.includedChunks.length === 0,
    searchMode: searchMeta.searchMode,
    semanticApplied: searchMeta.semanticApplied,
    semanticFallbackUsed: searchMeta.semanticFallbackUsed,
    errorCode: null,
    contextText: built.contextText,
    chunks: built.includedChunks,
    formattedResults: formatSearchApiResults(built.includedChunks),
    sources,
    truncated: built.truncated,
    totalTokensEstimate: built.totalTokensEstimate,
    retrievalLatencyMs,
    embeddingLatencyMs: embResult.latencyMs
  };
}

export {
  validateSearchQuery,
  getRagStatusSnapshot,
  checkRagHealth,
  auditRagIndex,
  formatSearchApiResults,
  extractPublicCitations,
  validateAnswerCitations,
  buildCompactRagContext
};

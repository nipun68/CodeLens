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
      reason: !cfg.enabled ? 'disabled' : 'misconfigured',
      indexName: cfg.indexName,
      counts: { totalRecords: 0, expectedRecords, uniqueParentCount: 0, uniqueTitleCount: 0 },
      missingOrInvalid: getRagDiagnostics(env).missingOrInvalid,
      timestamp: new Date().toISOString()
    };
  }

  const ragClient = client || getSharedRagClient({ env, fetchImpl, tokenProvider });
  const indexMeta = await ragClient.inspectIndex({ signal });

  const allDocs = [];
  let totalCount = null;
  let skip = 0;
  const safePageSize = Math.min(200, Math.max(10, Number(pageSize) || 100));

  while (allDocs.length < 1000) {
    const page = await ragClient.listIndexDocuments({ top: safePageSize, skip, signal });
    if (totalCount === null) totalCount = page.totalCount;
    const batch = Array.isArray(page.documents) ? page.documents : [];
    if (batch.length === 0) break;
    allDocs.push(...batch);
    skip += batch.length;
    if (totalCount !== null && allDocs.length >= totalCount) break;
    if (batch.length < safePageSize) break;
  }

  const seenChunkIds = new Set();
  const seenFingerprints = new Set();
  const uniqueParents = new Set();
  const uniqueTitles = new Set();
  const documentsByTitle = {};

  const missingTitleIds = [];
  const missingParentIds = [];
  const missingChunkIds = [];
  const emptyContentIds = [];
  const duplicateChunkIds = [];
  const duplicateContentIds = [];
  const undersizedChunkIds = [];
  const oversizedChunkIds = [];
  const tokenLengths = [];

  for (let i = 0; i < allDocs.length; i += 1) {
    const doc = allDocs[i] || {};
    const chunkId = String(doc[cfg.fields.idField] || '').trim();
    const parentId = String(doc[cfg.fields.parentIdField] || '').trim();
    const title = String(doc[cfg.fields.titleField] || '').trim();
    const content = String(doc[cfg.fields.contentField] || '').trim();
    const refId = chunkId || `row-${i + 1}`;

    if (!chunkId) missingChunkIds.push(refId);
    else if (seenChunkIds.has(chunkId)) duplicateChunkIds.push(chunkId);
    else seenChunkIds.add(chunkId);

    if (!title) missingTitleIds.push(refId);
    else {
      uniqueTitles.add(title);
      documentsByTitle[title] = (documentsByTitle[title] || 0) + 1;
    }

    if (!parentId) missingParentIds.push(refId);
    else uniqueParents.add(parentId);

    if (!content) {
      emptyContentIds.push(refId);
      tokenLengths.push(0);
      continue;
    }

    const fingerprint = content.toLowerCase().replace(/\s+/g, ' ').slice(0, 220);
    if (seenFingerprints.has(fingerprint)) duplicateContentIds.push(refId);
    else seenFingerprints.add(fingerprint);

    const tokens = estimateTokens(content);
    tokenLengths.push(tokens);
    if (tokens < 40) undersizedChunkIds.push(refId);
    if (tokens > 900) oversizedChunkIds.push(refId);
  }

  const totalTokens = tokenLengths.reduce((acc, n) => acc + n, 0);
  const totalRecords = allDocs.length;
  const minTokens = tokenLengths.length ? Math.min(...tokenLengths) : 0;
  const maxTokens = tokenLengths.length ? Math.max(...tokenLengths) : 0;
  const avgTokens = tokenLengths.length ? Math.round(totalTokens / tokenLengths.length) : 0;

  return {
    ok: totalRecords > 0 && missingChunkIds.length === 0 && emptyContentIds.length === 0 && duplicateChunkIds.length === 0,
    reason: 'audited',
    indexMeta,
    expectedCountMatched: totalRecords === expectedRecords,
    counts: {
      reportedTotalCount: totalCount ?? totalRecords,
      totalRecords,
      expectedRecords,
      uniqueParentCount: uniqueParents.size,
      uniqueTitleCount: uniqueTitles.size
    },
    chunkStats: {
      minTokens,
      maxTokens,
      avgTokens,
      undersizedCount: undersizedChunkIds.length,
      oversizedCount: oversizedChunkIds.length,
      undersizedSampleIds: undersizedChunkIds.slice(0, 10),
      oversizedSampleIds: oversizedChunkIds.slice(0, 10)
    },
    metadataQuality: {
      missingTitleCount: missingTitleIds.length,
      missingParentCount: missingParentIds.length,
      missingChunkIdCount: missingChunkIds.length,
      emptyContentCount: emptyContentIds.length,
      duplicateChunkIdCount: duplicateChunkIds.length,
      duplicateContentCount: duplicateContentIds.length,
      missingTitleSampleIds: missingTitleIds.slice(0, 10),
      missingParentSampleIds: missingParentIds.slice(0, 10),
      duplicateContentSampleIds: duplicateContentIds.slice(0, 10)
    },
    documentsByTitle,
    timestamp: new Date().toISOString()
  };
}

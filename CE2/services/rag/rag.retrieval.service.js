/**
 * Azure AI Search Vector & Hybrid Retrieval Service
 * Queries rag-1796711716008, deduplicates chunks, applies configurable score thresholds,
 * and preserves chunk_id, parent_id, title, and chunk content.
 */
import { getRagConfig } from '../../config/ragConfig.js';
import { getSharedRagClient } from './rag.client.js';
import { generateQueryEmbedding, normalizeQueryForEmbedding } from './rag.embedding.service.js';

export function normalizeRetrievedChunk(doc, fields) {
  const chunkId = String(doc?.[fields.idField] || doc?.id || '').trim();
  const parentId = String(doc?.[fields.parentIdField] || '').trim() || null;
  const title = String(doc?.[fields.titleField] || 'CodeLens Documentation').trim();
  const content = String(doc?.[fields.contentField] || '').trim();
  const rerankerScore = typeof doc?.['@search.rerankerScore'] === 'number' ? doc['@search.rerankerScore'] : null;
  const searchScore = typeof doc?.['@search.score'] === 'number' ? doc['@search.score'] : 0;

  return {
    chunkId,
    parentId,
    sourceId: parentId || chunkId || title,
    title,
    content,
    score: searchScore,
    rerankerScore
  };
}

export function deduplicateChunks(chunks = []) {
  const seenIds = new Set();
  const seenFingerprints = new Set();
  const output = [];

  for (const item of chunks) {
    if (!item?.content) continue;
    if (item.chunkId && seenIds.has(item.chunkId)) continue;
    const fingerprint = item.content.toLowerCase().replace(/\s+/g, ' ').slice(0, 220);
    if (seenFingerprints.has(fingerprint)) continue;

    if (item.chunkId) seenIds.add(item.chunkId);
    seenFingerprints.add(fingerprint);
    output.push(item);
  }
  return output;
}

export async function retrieveKnowledgeChunks({
  query,
  topK = null,
  scoreThreshold = undefined,
  searchMode = 'hybrid',
  env = process.env,
  client = null,
  fetchImpl = null,
  tokenProvider = null,
  signal = null
} = {}) {
  const cfg = getRagConfig(env);
  if (!cfg.enabled || !cfg.configured) {
    throw Object.assign(new Error('Azure AI Search RAG is not enabled or configured.'), {
      status: 503,
      code: 'RAG_NOT_CONFIGURED',
      category: 'not_configured',
      expose: true
    });
  }

  const cleanQuery = normalizeQueryForEmbedding(query);
  if (!cleanQuery) {
    throw Object.assign(new Error('Search query must not be empty.'), {
      status: 400,
      code: 'INVALID_SEARCH_QUERY',
      category: 'validation',
      expose: true
    });
  }

  const normalizedMode = ['hybrid', 'vector', 'keyword'].includes(String(searchMode || '').toLowerCase())
    ? String(searchMode).toLowerCase()
    : 'hybrid';
  const effectiveTopK = Math.min(20, Math.max(1, Number(topK || cfg.topK) || cfg.topK));
  const effectiveThreshold = scoreThreshold !== undefined ? scoreThreshold : cfg.scoreThreshold;
  const ragClient = client || getSharedRagClient({ env, fetchImpl, tokenProvider });

  const embResult = normalizedMode === 'keyword'
    ? null
    : await generateQueryEmbedding(cleanQuery, {
        env,
        client: ragClient,
        fetchImpl,
        tokenProvider,
        signal
      });

  const searchStartMs = Date.now();
  const selectFields = [
    cfg.fields.idField,
    cfg.fields.parentIdField,
    cfg.fields.titleField,
    cfg.fields.contentField
  ].filter(Boolean);

  const rawResponse = await ragClient.searchDocuments({
    searchText: cleanQuery,
    vector: embResult ? embResult.embedding : null,
    topK: effectiveTopK,
    selectFields,
    useSemantic: cfg.useSemantic,
    searchMode: normalizedMode,
    signal
  });
  const retrievalLatencyMs = Date.now() - searchStartMs;

  const rawDocs = Array.isArray(rawResponse?.value) ? rawResponse.value : [];
  let normalized = rawDocs
    .map(doc => normalizeRetrievedChunk(doc, cfg.fields))
    .filter(c => c.content.length > 0);

  if (effectiveThreshold !== null && effectiveThreshold !== undefined && Number.isFinite(Number(effectiveThreshold))) {
    const cutoff = Number(effectiveThreshold);
    normalized = normalized.filter(c => {
      const rankScore = c.rerankerScore !== null ? c.rerankerScore : c.score;
      return rankScore >= cutoff;
    });
  }

  normalized.sort((a, b) => {
    const scoreA = a.rerankerScore !== null ? a.rerankerScore : a.score;
    const scoreB = b.rerankerScore !== null ? b.rerankerScore : b.score;
    return scoreB - scoreA;
  });

  const deduplicated = deduplicateChunks(normalized).slice(0, effectiveTopK);
  const meta = rawResponse?._ragMeta || {};

  return {
    query: cleanQuery,
    searchMode: meta.searchMode || normalizedMode,
    semanticApplied: Boolean(meta.semanticApplied),
    semanticFallbackUsed: Boolean(meta.semanticFallbackUsed),
    chunks: deduplicated,
    totalReturned: rawDocs.length,
    totalAfterFilter: deduplicated.length,
    embeddingLatencyMs: embResult ? embResult.latencyMs : 0,
    embeddingCached: embResult ? embResult.cached : false,
    retrievalLatencyMs
  };
}

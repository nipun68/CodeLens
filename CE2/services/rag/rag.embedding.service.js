/**
 * Query Embedding Service
 * Converts normalized user search queries into 1536-dim embeddings via text-embedding-3-small,
 * strictly validating dimensions and caching normalized public query embeddings safely.
 */
import { getRagConfig } from '../../config/ragConfig.js';
import { getSharedRagClient } from './rag.client.js';

const embeddingCache = new Map();

export function clearEmbeddingCache() {
  embeddingCache.clear();
}

export function normalizeQueryForEmbedding(query) {
  return String(query || '').trim().replace(/\s+/g, ' ').slice(0, 2000);
}

export async function generateQueryEmbedding(query, { env = process.env, client = null, fetchImpl = null, tokenProvider = null, signal = null } = {}) {
  const cleanQuery = normalizeQueryForEmbedding(query);
  if (!cleanQuery) {
    throw Object.assign(new Error('Search query must not be empty.'), {
      status: 400,
      code: 'INVALID_SEARCH_QUERY',
      category: 'validation',
      expose: true
    });
  }

  const cfg = getRagConfig(env);
  if (!cfg.openaiEndpointValid || (!cfg.openaiApiKey && !cfg.openaiUseManagedIdentity)) {
    throw Object.assign(new Error('Azure OpenAI embeddings endpoint is not configured.'), {
      status: 503,
      code: 'RAG_NOT_CONFIGURED',
      category: 'not_configured',
      expose: true
    });
  }

  const cacheKey = `${cfg.openaiEndpoint}::${cfg.embeddingDeployment}::${cleanQuery.toLowerCase()}`;
  const now = Date.now();
  if (cfg.cacheTtlMs > 0) {
    const hit = embeddingCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      // Refresh LRU insertion order
      embeddingCache.delete(cacheKey);
      embeddingCache.set(cacheKey, hit);
      return {
        embedding: hit.embedding,
        dimensions: hit.embedding.length,
        cached: true,
        latencyMs: 0
      };
    }
    if (hit) embeddingCache.delete(cacheKey);
  }

  const startMs = Date.now();
  const ragClient = client || getSharedRagClient({ env, fetchImpl, tokenProvider });
  const result = await ragClient.createEmbedding(cleanQuery, { signal });
  const vector = result?.embedding;

  if (!Array.isArray(vector) || vector.length !== cfg.expectedDimensions || !vector.every(v => typeof v === 'number' && Number.isFinite(v))) {
    throw Object.assign(
      new Error(`Invalid embedding dimensions: expected ${cfg.expectedDimensions}.`),
      { status: 502, code: 'RAG_INVALID_EMBEDDING', category: 'invalid_embedding', expose: true }
    );
  }

  if (cfg.cacheTtlMs > 0) {
    if (embeddingCache.size >= cfg.cacheMaxEntries) {
      const oldestKey = embeddingCache.keys().next().value;
      if (oldestKey !== undefined) embeddingCache.delete(oldestKey);
    }
    embeddingCache.set(cacheKey, {
      embedding: vector,
      expiresAt: now + cfg.cacheTtlMs
    });
  }

  return {
    embedding: vector,
    dimensions: vector.length,
    cached: false,
    latencyMs: Date.now() - startMs
  };
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { retrieveGroundedKnowledge, auditRagIndex } from '../server/services/rag/index.js';
import { retrieveKnowledgeChunks } from '../server/services/rag/rag.retrieval.service.js';
import { clearRagClientCache } from '../server/services/rag/rag.client.js';
import { redactSensitivePii, sanitizeAiOutput, sanitizeUserPromptInput, extractCompletionText } from '../server/services/aiService.js';
import { scrubTelemetryEnvelope } from '../server/services/telemetryService.js';
import { runRagEvaluation } from '../scripts/evaluate-rag.js';

function makeRagEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    RAG_ENABLED: 'true',
    RAG_TOP_K: '5',
    RAG_MAX_CONTEXT_TOKENS: '1800',
    RAG_USE_SEMANTIC: 'true',
    AZURE_AI_SEARCH_ENDPOINT: 'https://codelens-knowledge-search.search.windows.net',
    AZURE_AI_SEARCH_API_KEY: 'test-search-key',
    AZURE_AI_SEARCH_INDEX: 'rag-1796711716008',
    AZURE_AI_SEARCH_SEMANTIC_CONFIG: 'rag-1796711716008-semantic-configuration',
    AZURE_OPENAI_ENDPOINT: 'https://codelens-ai-resource.cognitiveservices.azure.com',
    AZURE_OPENAI_API_KEY: 'test-openai-key',
    AZURE_OPENAI_EMBEDDING_DEPLOYMENT: 'text-embedding-3-small',
    AZURE_OPENAI_EMBEDDING_DIMENSIONS: '1536',
    ...overrides
  };
}

function makeVector(seed = 0.01) {
  return Array.from({ length: 1536 }, () => seed);
}

describe('RAG Search Modes, Semantic Fallback & 32-Record Index Audit', () => {
  it('supports explicit hybrid, vector, and keyword search modes with zero wasted embeddings on keyword mode', async () => {
    clearRagClientCache();
    const calls = [];
    const env = makeRagEnv();

    const mockFetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init.method || 'GET', body });

      if (url.includes('/embeddings')) {
        return new Response(JSON.stringify({ data: [{ embedding: makeVector(0.02) }], usage: { total_tokens: 6 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }

      if (url.includes('/docs/search')) {
        return new Response(JSON.stringify({
          '@odata.count': 1,
          value: [
            {
              chunk_id: 'doc-1',
              parent_id: 'python-execution.md',
              title: 'Python Code Execution',
              chunk: 'CodeLens executes Python 3.13 via Judge0 language ID 109.',
              '@search.score': 0.042,
              '@search.rerankerScore': 2.8
            }
          ]
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      return new Response('{}', { status: 404 });
    };

    const hybrid = await retrieveKnowledgeChunks({
      query: 'Python Judge0 execution',
      searchMode: 'hybrid',
      env,
      fetchImpl: mockFetch
    });
    assert.equal(hybrid.searchMode, 'hybrid');
    assert.equal(hybrid.semanticApplied, true);
    assert.equal(hybrid.semanticFallbackUsed, false);
    assert.equal(hybrid.chunks.length, 1);

    const hybridSearchCall = calls.find(c => c.url.includes('/docs/search'));
    assert.equal(hybridSearchCall.body.search, 'Python Judge0 execution');
    assert.equal(hybridSearchCall.body.vectorQueries.length, 1);
    assert.equal(hybridSearchCall.body.queryType, 'semantic');

    calls.length = 0;
    const vectorOnly = await retrieveKnowledgeChunks({
      query: 'vector representation of tree trace',
      searchMode: 'vector',
      env,
      fetchImpl: mockFetch
    });
    assert.equal(vectorOnly.searchMode, 'vector');
    assert.equal(vectorOnly.semanticApplied, false);
    const vectorSearchCall = calls.find(c => c.url.includes('/docs/search'));
    assert.equal(vectorSearchCall.body.search, undefined);
    assert.equal(vectorSearchCall.body.vectorQueries.length, 1);
    assert.equal(vectorSearchCall.body.queryType, undefined);

    calls.length = 0;
    const keywordOnly = await retrieveGroundedKnowledge({
      query: 'Judge0 HTTP 400 exact flag',
      searchMode: 'keyword',
      assistantType: 'xyz',
      strict: true,
      env,
      fetchImpl: mockFetch
    });
    assert.equal(keywordOnly.searchMode, 'keyword');
    assert.equal(keywordOnly.embeddingLatencyMs, 0);
    assert.equal(calls.filter(c => c.url.includes('/embeddings')).length, 0);
    const keywordSearchCall = calls.find(c => c.url.includes('/docs/search'));
    assert.equal(keywordSearchCall.body.search, 'Judge0 HTTP 400 exact flag');
    assert.equal(keywordSearchCall.body.vectorQueries, undefined);
  });

  it('falls back cleanly when Azure Semantic Ranker returns HTTP 400 on unsupported tier', async () => {
    clearRagClientCache();
    const env = makeRagEnv();
    let searchAttempt = 0;

    const mockFetch = async (url) => {
      if (url.includes('/embeddings')) {
        return new Response(JSON.stringify({ data: [{ embedding: makeVector(0.03) }] }), { status: 200 });
      }
      searchAttempt += 1;
      if (searchAttempt === 1) {
        return new Response(JSON.stringify({
          error: { code: 'FeatureNotSupportedInService', message: 'Semantic search is not enabled for this service.' }
        }), { status: 400 });

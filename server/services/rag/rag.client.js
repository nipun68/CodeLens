/**
 * Reusable Azure OpenAI Embeddings & Azure AI Search REST Client
 * Supports API-key and Azure Managed Identity authentication cleanly without extra client bloat.
 */
import { getRagConfig } from '../../config/ragConfig.js';

const RETRYABLE_HTTP_STATUS = new Set([429, 502, 503, 504]);
const clientRegistry = new Map();
const tokenCache = new Map();

function combineSignals(timeoutMs, externalSignal = null) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
}

function mapAzureHttpError(status, message, providerCode = null, service = 'azure-search') {
  if (status === 401 || status === 403) {
    return Object.assign(new Error(`Authentication failed for ${service}.`), {
      status: 503,
      code: 'RAG_AUTH_ERROR',
      category: 'auth_error',
      httpStatus: status,
      providerCode,
      expose: true
    });
  }
  if (status === 429) {
    return Object.assign(new Error(`${service} rate limit exceeded.`), {
      status: 429,
      code: 'RAG_RATE_LIMITED',
      category: 'rate_limit',
      httpStatus: 429,
      providerCode,
      expose: true
    });
  }
  return Object.assign(new Error(message || `${service} returned HTTP ${status}.`), {
    status: 502,
    code: 'RAG_UPSTREAM_ERROR',
    category: 'upstream_error',
    httpStatus: status,
    providerCode,
    expose: true
  });
}

function mapNetworkError(err, service) {
  if (err?.code && String(err.code).startsWith('RAG_')) return err;
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || err?.code === 'ABORT_ERR') {
    return Object.assign(new Error(`${service} request timed out.`), {
      status: 504,
      code: 'RAG_TIMEOUT',
      category: 'timeout',
      expose: true
    });
  }
  return Object.assign(new Error(`${service} is temporarily unreachable.`), {
    status: 503,
    code: 'RAG_UNREACHABLE',
    category: 'network_error',
    expose: true
  });
}

/**
 * Resolves Azure Managed Identity token when hosted on App Service / Container Apps / VM IMDS.
 */
export async function fetchManagedIdentityToken(resource, { env = process.env, fetchImpl = null } = {}) {
  const cacheKey = `${resource}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - 60000 > Date.now()) {
    return cached.token;
  }

  const fetchFn = fetchImpl || globalThis.fetch;
  let url;
  const headers = {};
  if (env.IDENTITY_ENDPOINT && env.IDENTITY_HEADER) {
    const u = new URL(env.IDENTITY_ENDPOINT);
    u.searchParams.set('api-version', '2019-08-01');
    u.searchParams.set('resource', resource);
    if (env.AZURE_CLIENT_ID) u.searchParams.set('client_id', env.AZURE_CLIENT_ID);
    url = u.toString();
    headers['X-IDENTITY-HEADER'] = env.IDENTITY_HEADER;
  } else {
    const imds = new URL('http://169.254.169.254/metadata/identity/oauth2/token');
    imds.searchParams.set('api-version', '2018-02-01');
    imds.searchParams.set('resource', resource);
    if (env.AZURE_CLIENT_ID) imds.searchParams.set('client_id', env.AZURE_CLIENT_ID);
    url = imds.toString();
    headers.Metadata = 'true';
  }

  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(4000) });
  if (!res.ok) {
    throw mapAzureHttpError(res.status, 'Failed to acquire Azure Managed Identity token.', null, 'managed-identity');
  }
  const data = await res.json();
  if (!data?.access_token) {
    throw Object.assign(new Error('Managed Identity returned an empty token.'), {
      status: 503,
      code: 'RAG_AUTH_ERROR',
      category: 'auth_error',
      expose: true
    });
  }
  const ttlSec = Number(data.expires_in || 3600);
  tokenCache.set(cacheKey, {
    token: data.access_token,
    expiresAtMs: Date.now() + ttlSec * 1000
  });
  return data.access_token;
}

export function resolveEmbeddingEndpointUrl(config) {
  let clean = String(config.openaiEndpoint || '').trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(clean);
    const strippedPath = parsed.pathname
      .replace(/\/openai\/responses$/i, '')
      .replace(/\/chat\/completions$/i, '')
      .replace(/\/responses$/i, '')
      .replace(/\/api\/projects\/[^/]+$/i, '')
      .replace(/\/+$/, '');
    clean = `${parsed.origin}${strippedPath}`;
  } catch {
    clean = clean
      .replace(/\?.*$/, '')
      .replace(/\/openai\/responses$/i, '')
      .replace(/\/chat\/completions$/i, '')
      .replace(/\/responses$/i, '')
      .replace(/\/api\/projects\/[^/]+$/i, '');
  }
  const lower = clean.toLowerCase();
  const dep = encodeURIComponent(config.embeddingDeployment);
  const ver = encodeURIComponent(config.openaiApiVersion);

  if (lower.includes('/openai/v1')) {
    return clean.endsWith('/embeddings') ? clean : `${clean}/embeddings`;
  }
  if (lower.endsWith('/models')) {
    return `${clean}/embeddings?api-version=${ver}`;
  }
  return `${clean}/openai/deployments/${dep}/embeddings?api-version=${ver}`;
}

export class AzureRagClient {
  constructor({ config, fetchImpl = null, tokenProvider = null } = {}) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.tokenProvider = tokenProvider;
  }

  async getAuthHeaders(kind = 'search') {
    if (kind === 'search') {
      if (this.config.searchApiKey && !this.config.useManagedIdentity) {
        return { 'api-key': this.config.searchApiKey };
      }
      if (this.tokenProvider) {
        const tok = await this.tokenProvider('https://search.azure.com');
        return { Authorization: `Bearer ${tok}` };
      }
      if (this.config.useManagedIdentity) {
        const tok = await fetchManagedIdentityToken('https://search.azure.com', { fetchImpl: this.fetchImpl });
        return { Authorization: `Bearer ${tok}` };
      }
      if (this.config.searchApiKey) {
        return { 'api-key': this.config.searchApiKey };
      }
    } else {
      if (this.config.openaiApiKey && !this.config.openaiUseManagedIdentity) {
        return { 'api-key': this.config.openaiApiKey, Authorization: `Bearer ${this.config.openaiApiKey}` };
      }
      if (this.tokenProvider) {
        const tok = await this.tokenProvider('https://cognitiveservices.azure.com');
        return { Authorization: `Bearer ${tok}` };
      }
      if (this.config.openaiUseManagedIdentity) {
        const tok = await fetchManagedIdentityToken('https://cognitiveservices.azure.com', { fetchImpl: this.fetchImpl });
        return { Authorization: `Bearer ${tok}` };
      }
      if (this.config.openaiApiKey) {
        return { 'api-key': this.config.openaiApiKey };
      }
    }
    throw Object.assign(new Error(`Missing credentials for Azure ${kind}.`), {
      status: 503,
      code: 'RAG_NOT_CONFIGURED',
      category: 'not_configured',
      expose: true
    });
  }

  async executeWithRetry(fn, { maxRetries = this.config.maxRetries, signal = null, service = 'azure-search' } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        throw mapNetworkError(signal.reason || new DOMException('Aborted', 'AbortError'), service);
      }
      if (attempt > 0) {
        await new Promise(r => setTimeout(r, 200 * attempt));
      }
      try {
        return await fn(attempt);
      } catch (err) {
        const mapped = err?.code?.startsWith('RAG_') ? err : mapNetworkError(err, service);
        lastErr = mapped;
        const retryable = mapped.code === 'RAG_RATE_LIMITED'
          || mapped.code === 'RAG_TIMEOUT'
          || mapped.code === 'RAG_UNREACHABLE'
          || RETRYABLE_HTTP_STATUS.has(mapped.httpStatus);
        if (retryable && attempt < maxRetries && !signal?.aborted) {
          continue;
        }
        throw mapped;
      }
    }
    throw lastErr;
  }

  async createEmbedding(text, { signal = null } = {}) {
    const url = resolveEmbeddingEndpointUrl(this.config);
    const fetchFn = this.fetchImpl || globalThis.fetch;
    const isAzureDeploymentUrl = url.includes('/openai/deployments/');
    const body = JSON.stringify(
      isAzureDeploymentUrl
        ? { input: text }
        : { input: text, model: this.config.embeddingDeployment }
    );

    return this.executeWithRetry(async () => {
      const authHeaders = await this.getAuthHeaders('openai');
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeaders },
        body,
        signal: combineSignals(this.config.timeoutMs, signal)
      });

      const rawText = await res.text().catch(() => '');
      let data = null;
      try { data = rawText ? JSON.parse(rawText) : null; } catch {}

      if (!res.ok) {
        const msg = data?.error?.message || `Azure OpenAI embeddings failed [HTTP ${res.status}]`;
        throw mapAzureHttpError(res.status, msg, data?.error?.code || null, 'azure-openai-embeddings');
      }

      const vector = data?.data?.[0]?.embedding;
      if (!Array.isArray(vector) || vector.length !== this.config.expectedDimensions) {
        throw Object.assign(
          new Error(`Expected ${this.config.expectedDimensions}-dim embedding, received ${Array.isArray(vector) ? vector.length : 0}.`),
          { status: 502, code: 'RAG_INVALID_EMBEDDING', category: 'invalid_embedding', expose: true }
        );
      }
      return {
        embedding: vector,
        usage: data?.usage || null
      };
    }, { signal, service: 'azure-openai-embeddings' });
  }

  async searchDocuments({
    searchText,
    vector,
    topK,
    selectFields,
    useSemantic = this.config.useSemantic,
    searchMode = 'hybrid',
    signal = null
  } = {}) {
    const mode = ['hybrid', 'vector', 'keyword'].includes(String(searchMode || '').toLowerCase())
      ? String(searchMode).toLowerCase()
      : 'hybrid';
    const base = this.config.searchEndpoint.replace(/\/+$/, '');
    const url = `${base}/indexes/${encodeURIComponent(this.config.indexName)}/docs/search?api-version=${encodeURIComponent(this.config.searchApiVersion)}`;
    const fetchFn = this.fetchImpl || globalThis.fetch;

    const buildBody = (semanticEnabled) => {
      const body = {
        count: true,
        top: topK,
        select: selectFields.join(',')
      };
      if (mode !== 'vector') {
        body.search = searchText || '*';
      }
      if (mode !== 'keyword' && Array.isArray(vector) && vector.length > 0) {
        body.vectorQueries = [
          {
            kind: 'vector',
            vector,
            fields: this.config.fields.vectorField,
            k: topK
          }
        ];
      }
      if (semanticEnabled && mode !== 'vector' && this.config.fields.semanticConfiguration) {
        body.queryType = 'semantic';
        body.semanticConfiguration = this.config.fields.semanticConfiguration;
      }
      return body;
    };

    const runQuery = async (semanticEnabled) => {
      return this.executeWithRetry(async () => {
        const authHeaders = await this.getAuthHeaders('search');
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeaders },
          body: JSON.stringify(buildBody(semanticEnabled)),
          signal: combineSignals(this.config.timeoutMs, signal)
        });

        const rawText = await res.text().catch(() => '');
        let data = null;
        try { data = rawText ? JSON.parse(rawText) : null; } catch {}

        if (!res.ok) {
          const errMsg = data?.error?.message || `Azure AI Search failed [HTTP ${res.status}]`;
          const err = mapAzureHttpError(res.status, errMsg, data?.error?.code || null, 'azure-ai-search');
          err.rawMessage = errMsg;
          throw err;
        }
        return data;
      }, { signal, service: 'azure-ai-search' });
    };

    const attachMeta = (payload, semanticApplied, semanticFallbackUsed) => {
      if (payload && typeof payload === 'object') {
        Object.defineProperty(payload, '_ragMeta', {
          value: { searchMode: mode, semanticApplied, semanticFallbackUsed },
          enumerable: false,
          configurable: true
        });
      }
      return payload;
    };

    const canUseSemantic = Boolean(useSemantic && mode !== 'vector' && this.config.fields.semanticConfiguration);
    try {
      const data = await runQuery(canUseSemantic);
      return attachMeta(data, canUseSemantic, false);
    } catch (err) {
      // Fall back transparently to hybrid vector+keyword if semantic ranker is disabled/unsupported on service tier
      if (canUseSemantic && err.httpStatus === 400 && /semantic/i.test(err.rawMessage || err.message || '')) {
        const data = await runQuery(false);
        return attachMeta(data, false, true);
      }
      throw err;
    }
  }

  async listIndexDocuments({ top = 100, skip = 0, selectFields = null, signal = null } = {}) {
    const base = this.config.searchEndpoint.replace(/\/+$/, '');
    const url = `${base}/indexes/${encodeURIComponent(this.config.indexName)}/docs/search?api-version=${encodeURIComponent(this.config.searchApiVersion)}`;
    const fetchFn = this.fetchImpl || globalThis.fetch;
    const fields = Array.isArray(selectFields) && selectFields.length
      ? selectFields
      : [
          this.config.fields.idField,
          this.config.fields.parentIdField,
          this.config.fields.titleField,
          this.config.fields.contentField
        ].filter(Boolean);

    return this.executeWithRetry(async () => {
      const authHeaders = await this.getAuthHeaders('search');
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeaders },
        body: JSON.stringify({
          search: '*',
          count: true,
          top,
          skip,
          select: fields.join(',')
        }),
        signal: combineSignals(this.config.timeoutMs, signal)
      });

      const rawText = await res.text().catch(() => '');
      let data = null;
      try { data = rawText ? JSON.parse(rawText) : null; } catch {}

      if (!res.ok) {
        const errMsg = data?.error?.message || `Azure AI Search document listing failed [HTTP ${res.status}]`;
        throw mapAzureHttpError(res.status, errMsg, data?.error?.code || null, 'azure-ai-search');
      }

      const documents = Array.isArray(data?.value) ? data.value : [];
      return {
        totalCount: typeof data?.['@odata.count'] === 'number' ? data['@odata.count'] : documents.length,
        documents
      };
    }, { signal, service: 'azure-ai-search' });
  }

  async inspectIndex({ signal = null } = {}) {
    const base = this.config.searchEndpoint.replace(/\/+$/, '');
    const url = `${base}/indexes/${encodeURIComponent(this.config.indexName)}?api-version=${encodeURIComponent(this.config.searchApiVersion)}`;
    const fetchFn = this.fetchImpl || globalThis.fetch;
    const authHeaders = await this.getAuthHeaders('search');
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...authHeaders },
      signal: combineSignals(this.config.timeoutMs, signal)
    });
    if (!res.ok) {
      throw mapAzureHttpError(res.status, `Azure AI Search index check failed [HTTP ${res.status}]`, null, 'azure-ai-search');
    }
    const indexMeta = await res.json();
    return {
      name: indexMeta?.name || this.config.indexName,
      fieldCount: Array.isArray(indexMeta?.fields) ? indexMeta.fields.length : 0,
      hasSemantic: Boolean(indexMeta?.semantic?.configurations?.length)
    };
  }
}

export function getSharedRagClient({ env = process.env, fetchImpl = null, tokenProvider = null } = {}) {
  if (fetchImpl || tokenProvider) {
    return new AzureRagClient({ config: getRagConfig(env), fetchImpl, tokenProvider });
  }
  const cfg = getRagConfig(env);
  const key = [
    cfg.searchEndpoint,
    cfg.indexName,
    cfg.searchAuthMode,
    cfg.openaiEndpoint,
    cfg.embeddingDeployment,
    cfg.openaiAuthMode
  ].join('::');

  if (!clientRegistry.has(key)) {
    clientRegistry.set(key, new AzureRagClient({ config: cfg }));
  }
  return clientRegistry.get(key);
}

export function clearRagClientCache() {
  clientRegistry.clear();
  tokenCache.clear();
}

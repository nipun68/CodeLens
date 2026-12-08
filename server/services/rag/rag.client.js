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

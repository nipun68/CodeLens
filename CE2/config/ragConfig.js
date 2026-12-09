/**
 * Centralized Azure AI Search & Embeddings RAG Configuration
 * All API keys and endpoints remain strictly server-side.
 * Never invent default endpoints or credentials.
 */

const parsePositiveInt = (val, fallback) => {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

const parseOptionalScore = (val) => {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export function isValidAzureEndpointUrl(endpoint, { allowLocalhost = process.env.NODE_ENV !== 'production' } = {}) {
  if (!endpoint || typeof endpoint !== 'string') return false;
  try {
    const parsed = new URL(endpoint.trim());
    if (parsed.protocol === 'https:') return true;
    return Boolean(allowLocalhost && parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname));
  } catch {
    return false;
  }
}

export function getRagConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const enabled = env.RAG_ENABLED !== 'false';

  const searchEndpoint = (env.AZURE_AI_SEARCH_ENDPOINT || '').trim().replace(/\/+$/, '');
  const searchApiKey = (env.AZURE_AI_SEARCH_API_KEY || '').trim();
  const indexName = (env.AZURE_AI_SEARCH_INDEX_NAME || 'rag-1796711716008').trim();
  const searchApiVersion = (env.AZURE_AI_SEARCH_API_VERSION || '2024-07-01').trim();
  const useManagedIdentity = env.AZURE_AI_SEARCH_USE_MANAGED_IDENTITY === 'true'
    || env.AZURE_AI_SEARCH_AUTH_MODE === 'managed-identity'
    || Boolean(production && !searchApiKey && (env.IDENTITY_ENDPOINT || env.MSI_ENDPOINT || env.AZURE_CLIENT_ID));

  // Embeddings fall back cleanly to configured Foundry OpenAI resource when hosted together
  const openaiEndpoint = (env.AZURE_OPENAI_ENDPOINT || env.FOUNDRY_PROJECT_ENDPOINT || '').trim().replace(/\/+$/, '');
  const openaiApiKey = (env.AZURE_OPENAI_API_KEY || env.FOUNDRY_API_KEY || '').trim();
  const chatDeployment = (env.AZURE_OPENAI_CHAT_DEPLOYMENT || env.FOUNDRY_MODEL_DEPLOYMENT || 'codelens-chat-model').trim();
  const embeddingDeployment = (env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT || 'text-embedding-3-small').trim();
  const openaiApiVersion = (env.AZURE_OPENAI_API_VERSION || env.FOUNDRY_API_VERSION || '2024-05-01-preview').trim();
  const openaiUseManagedIdentity = env.AZURE_OPENAI_USE_MANAGED_IDENTITY === 'true'
    || Boolean(production && !openaiApiKey && (env.IDENTITY_ENDPOINT || env.MSI_ENDPOINT || env.AZURE_CLIENT_ID));

  // Exact schema metadata from provisioned Azure AI Search index
  const fields = {
    vectorField: (env.AZURE_AI_SEARCH_VECTOR_FIELD || 'text_vector').trim(),
    contentField: (env.AZURE_AI_SEARCH_CONTENT_FIELD || 'chunk').trim(),
    titleField: (env.AZURE_AI_SEARCH_TITLE_FIELD || 'title').trim(),
    idField: (env.AZURE_AI_SEARCH_ID_FIELD || 'chunk_id').trim(),
    parentIdField: (env.AZURE_AI_SEARCH_PARENT_FIELD || 'parent_id').trim(),
    semanticConfiguration: (env.AZURE_AI_SEARCH_SEMANTIC_CONFIG || `${indexName}-semantic-configuration`).trim(),
    vectorProfile: (env.AZURE_AI_SEARCH_VECTOR_PROFILE || `${indexName}-aiFoundryCatalog-text-profile`).trim()
  };

  const useSemantic = env.RAG_USE_SEMANTIC !== 'false';
  const expectedDimensions = parsePositiveInt(env.RAG_EMBEDDING_DIMENSIONS, 1536);
  const topK = Math.min(20, parsePositiveInt(env.RAG_TOP_K, 5));
  const scoreThreshold = parseOptionalScore(env.RAG_SCORE_THRESHOLD);
  const maxContextTokens = parsePositiveInt(env.RAG_MAX_CONTEXT_TOKENS, 1600);
  const timeoutMs = parsePositiveInt(env.RAG_TIMEOUT_MS, 10000);
  const maxRetries = Math.min(3, Math.max(0, Number(env.RAG_MAX_RETRIES ?? 1) || 0));
  const cacheTtlMs = Math.max(0, Number(env.RAG_EMBEDDING_CACHE_TTL_MS ?? 5 * 60 * 1000) || 0);
  const cacheMaxEntries = parsePositiveInt(env.RAG_EMBEDDING_CACHE_MAX_ENTRIES, 200);

  const searchEndpointValid = isValidAzureEndpointUrl(searchEndpoint, { allowLocalhost: !production });
  const openaiEndpointValid = isValidAzureEndpointUrl(openaiEndpoint, { allowLocalhost: !production });
  const searchAuthConfigured = Boolean(searchApiKey || useManagedIdentity);
  const openaiAuthConfigured = Boolean(openaiApiKey || openaiUseManagedIdentity);

  const configured = Boolean(
    enabled &&
    searchEndpointValid &&
    searchAuthConfigured &&
    indexName &&
    openaiEndpointValid &&
    openaiAuthConfigured &&
    embeddingDeployment
  );

  return {
    enabled,
    configured,
    production,
    searchEndpoint,
    searchEndpointValid,
    searchApiKey,
    searchAuthMode: useManagedIdentity && !searchApiKey ? 'managed-identity' : (searchApiKey ? 'api-key' : 'unconfigured'),
    useManagedIdentity,
    indexName,
    searchApiVersion,
    openaiEndpoint,
    openaiEndpointValid,
    openaiApiKey,
    openaiAuthMode: openaiUseManagedIdentity && !openaiApiKey ? 'managed-identity' : (openaiApiKey ? 'api-key' : 'unconfigured'),
    openaiUseManagedIdentity,
    chatDeployment,
    embeddingDeployment,
    openaiApiVersion,
    fields,
    useSemantic,
    expectedDimensions,
    topK,
    scoreThreshold,
    maxContextTokens,
    timeoutMs,
    maxRetries,
    cacheTtlMs,
    cacheMaxEntries
  };
}

/**
 * Validates RAG configuration when enabled and returns detailed non-secret diagnostics.
 */
export function validateRagConfig(env = process.env) {
  const config = getRagConfig(env);
  const errors = [];

  if (!config.enabled) {
    return { valid: true, enabled: false, configured: false, errors, config };
  }

  if (!config.searchEndpoint) {
    errors.push('AZURE_AI_SEARCH_ENDPOINT is required when RAG_ENABLED is true.');
  } else if (!config.searchEndpointValid) {
    errors.push('AZURE_AI_SEARCH_ENDPOINT must be a valid HTTPS Azure AI Search URL.');
  }

  if (!config.searchApiKey && !config.useManagedIdentity) {
    errors.push('AZURE_AI_SEARCH_API_KEY (or Managed Identity in Azure) is required for Azure AI Search.');
  }

  if (!config.indexName) {
    errors.push('AZURE_AI_SEARCH_INDEX_NAME is required.');
  }

  if (!config.openaiEndpoint) {
    errors.push('AZURE_OPENAI_ENDPOINT (or FOUNDRY_PROJECT_ENDPOINT) is required for query embeddings.');
  } else if (!config.openaiEndpointValid) {
    errors.push('AZURE_OPENAI_ENDPOINT must be a valid HTTPS endpoint URL.');
  }

  if (!config.openaiApiKey && !config.openaiUseManagedIdentity) {
    errors.push('AZURE_OPENAI_API_KEY (or FOUNDRY_API_KEY / Managed Identity) is required for query embeddings.');
  }

  if (!config.embeddingDeployment) {
    errors.push('AZURE_OPENAI_EMBEDDING_DEPLOYMENT is required.');
  }

  return {
    valid: errors.length === 0,
    enabled: config.enabled,
    configured: config.configured,
    errors,
    config
  };
}

/**
 * Non-secret diagnostics safe for API status / health checks and telemetry.
 */
export function getRagDiagnostics(env = process.env) {
  const validation = validateRagConfig(env);
  const cfg = validation.config;

  let searchHost = null;
  if (cfg.searchEndpointValid) {
    try { searchHost = new URL(cfg.searchEndpoint).host; } catch {}
  }
  let openaiHost = null;
  if (cfg.openaiEndpointValid) {
    try { openaiHost = new URL(cfg.openaiEndpoint).host; } catch {}
  }

  return {
    enabled: cfg.enabled,
    configured: cfg.configured,
    valid: validation.valid,
    searchHost,
    searchAuthMode: cfg.searchAuthMode,
    indexName: cfg.indexName,
    searchApiVersion: cfg.searchApiVersion,
    openaiHost,
    openaiAuthMode: cfg.openaiAuthMode,
    chatDeployment: cfg.chatDeployment,
    embeddingDeployment: cfg.embeddingDeployment,
    expectedDimensions: cfg.expectedDimensions,
    useSemantic: cfg.useSemantic,
    semanticConfiguration: cfg.fields.semanticConfiguration,
    vectorProfile: cfg.fields.vectorProfile,
    topK: cfg.topK,
    scoreThreshold: cfg.scoreThreshold,
    maxContextTokens: cfg.maxContextTokens,
    timeoutMs: cfg.timeoutMs,
    missingOrInvalid: validation.errors
  };
}

export default getRagConfig;

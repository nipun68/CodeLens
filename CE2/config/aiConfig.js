/**
 * Centralized Azure AI Foundry & Assistant Configuration
 * All sensitive credentials remain strictly server-side.
 */

const parsePositiveInt = (val, fallback) => {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

const VALID_ENDPOINT = (endpoint) => {
  if (!endpoint) return false;
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol === 'https:') return true;
    return parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  } catch {
    return false;
  }
};

const VALID_DEPLOYMENT = (name) => /^[a-zA-Z0-9._-]{1,120}$/.test(name || '');

const VALID_API_VERSION = /^\d{4}-\d{2}-\d{2}(?:-preview)?$/i;

export function normalizeAzureBaseEndpoint(rawUrl = '') {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    // Strip portal/target operation suffixes while preserving host + valid base prefixes
    const strippedPath = parsed.pathname
      .replace(/\/openai\/responses$/i, '')
      .replace(/\/chat\/completions$/i, '')
      .replace(/\/responses$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${strippedPath}`;
  } catch {
    return cleaned;
  }
}

export function getAiConfig(env = process.env) {
  const rawEndpoint = String(
    env.FOUNDRY_PROJECT_ENDPOINT !== undefined
      ? env.FOUNDRY_PROJECT_ENDPOINT
      : (env.AZURE_OPENAI_ENDPOINT || '')
  ).trim();
  const endpoint = normalizeAzureBaseEndpoint(rawEndpoint);
  const apiKey = String(
    env.FOUNDRY_API_KEY !== undefined
      ? env.FOUNDRY_API_KEY
      : (env.AZURE_OPENAI_API_KEY || '')
  ).trim();
  const modelDeployment = String(
    env.FOUNDRY_MODEL_DEPLOYMENT !== undefined
      ? env.FOUNDRY_MODEL_DEPLOYMENT
      : (env.AZURE_OPENAI_CHAT_DEPLOYMENT || env.AZURE_OPENAI_DEPLOYMENT_NAME || '')
  ).trim();
  const enabled = env.AI_ENABLED !== 'false';
  const apiVersion = (env.FOUNDRY_API_VERSION || env.AZURE_OPENAI_API_VERSION || '2024-05-01-preview').trim();
  const apiVersionValid = VALID_API_VERSION.test(apiVersion);
  const apiMode = (env.FOUNDRY_API_MODE || 'auto').trim().toLowerCase();
  const tokenParamMode = (env.FOUNDRY_TOKEN_PARAM || 'auto').trim().toLowerCase();
  const temperatureMode = (env.FOUNDRY_TEMPERATURE_MODE || 'auto').trim().toLowerCase();
  const topPMode = (env.FOUNDRY_TOP_P_MODE || 'auto').trim().toLowerCase();
  const reasoningEffort = (env.FOUNDRY_REASONING_EFFORT || 'auto').trim().toLowerCase();

  const endpointValid = VALID_ENDPOINT(endpoint);
  const deploymentValid = VALID_DEPLOYMENT(modelDeployment);

  return {
    enabled,
    endpoint,
    rawEndpoint,
    endpointValid,
    apiKey,
    modelDeployment,
    deploymentValid,
    apiVersion,
    apiVersionValid,
    apiMode,
    tokenParamMode,
    temperatureMode,
    topPMode,
    reasoningEffort,
    configured: Boolean(enabled && endpoint && apiKey && modelDeployment),
    requestTimeoutMs: parsePositiveInt(env.AI_REQUEST_TIMEOUT_MS, 25000),
    maxInputTokens: parsePositiveInt(env.AI_MAX_INPUT_TOKENS, 4000),
    maxOutputTokens: parsePositiveInt(env.AI_MAX_OUTPUT_TOKENS, 1200),
    xyzTemperature: Number.isFinite(Number(env.AI_XYZ_TEMPERATURE)) ? Math.min(1, Math.max(0, Number(env.AI_XYZ_TEMPERATURE))) : 0.2,
    mentorTemperature: Number.isFinite(Number(env.AI_MENTOR_TEMPERATURE)) ? Math.min(1, Math.max(0, Number(env.AI_MENTOR_TEMPERATURE))) : 0.3,
    topP: env.AI_TOP_P !== undefined && env.AI_TOP_P !== '' && Number.isFinite(Number(env.AI_TOP_P))
      ? Math.min(1, Math.max(0.05, Number(env.AI_TOP_P)))
      : null,
    piiProtectionEnabled: env.AI_PII_PROTECTION_ENABLED !== 'false',
    maxRetries: Math.min(4, Math.max(0, Number(env.AI_MAX_RETRIES ?? 2) || 0)),
    retryBaseDelayMs: parsePositiveInt(env.AI_RETRY_BASE_DELAY_MS, 400),
    conversationRetentionDays: parsePositiveInt(env.AI_CONVERSATION_RETENTION_DAYS, 90),
    countFailedUsage: env.AI_COUNT_FAILED_USAGE === 'true',
    inputCostPer1kUsd: Number(env.AI_INPUT_COST_PER_1K_USD || 0.0015),
    outputCostPer1kUsd: Number(env.AI_OUTPUT_COST_PER_1K_USD || 0.006),
  };
}

/**
 * Returns strictly non-secret AI configuration diagnostics safe for health/status responses.
 */
export function getAiDiagnostics(env = process.env) {
  const cfg = getAiConfig(env);
  let endpointHost = null;
  if (cfg.endpointValid) {
    try {
      endpointHost = new URL(cfg.endpoint).host || null;
    } catch {
      endpointHost = null;
    }
  }
  return {
    enabled: cfg.enabled,
    configured: cfg.configured,
    endpointValid: cfg.endpointValid,
    deploymentValid: cfg.deploymentValid,
    apiVersionValid: cfg.apiVersionValid,
    endpointHost,
    modelDeployment: cfg.configured ? cfg.modelDeployment : null,
    apiMode: cfg.apiMode,
    apiVersion: cfg.apiVersion,
    requestTimeoutMs: cfg.requestTimeoutMs,
    maxInputTokens: cfg.maxInputTokens,
    maxOutputTokens: cfg.maxOutputTokens,
    maxRetries: cfg.maxRetries
  };
}

export default getAiConfig;

/**
 * Azure Application Insights Telemetry Service
 * Integrates the official `applicationinsights` Node.js SDK when configured.
 * Strictly scrubs API keys, connection strings, tokens, and never records prompts or user source code.
 */

const SECRET_ENV_KEYS = [
  'FOUNDRY_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'AZURE_AI_SEARCH_API_KEY',
  'AZURE_SPEECH_KEY',
  'JWT_SECRET',
  'MONGODB_URI',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'SMTP_PASS',
  'GMAIL_APP_PASSWORD',
  'APPLICATIONINSIGHTS_CONNECTION_STRING',
  'APPINSIGHTS_INSTRUMENTATIONKEY'
];

export function redactTelemetryValue(value, env = process.env) {
  if (typeof value !== 'string') return value;
  let cleaned = value;
  for (const key of SECRET_ENV_KEYS) {
    const secret = env[key];
    if (secret && secret.length >= 6) {
      cleaned = cleaned.split(secret).join('[REDACTED]');
    }
  }
  cleaned = cleaned.replace(/(api-key|authorization|x-api-key)=([^&\s]+)/gi, '$1=[REDACTED]');
  return cleaned;
}

export function scrubTelemetryEnvelope(envelope, env = process.env) {
  if (!envelope || typeof envelope !== 'object') return true;
  const baseData = envelope.data?.baseData;
  if (baseData && typeof baseData === 'object') {
    if (typeof baseData.data === 'string') {
      baseData.data = redactTelemetryValue(baseData.data, env);
    }
    if (typeof baseData.target === 'string') {
      baseData.target = redactTelemetryValue(baseData.target, env);
    }
    if (typeof baseData.name === 'string') {
      baseData.name = redactTelemetryValue(baseData.name, env);
    }
    if (baseData.properties && typeof baseData.properties === 'object') {
      for (const [k, v] of Object.entries(baseData.properties)) {
        if (/prompt|code|password|secret|token|apikey|api_key|authorization|cookie/i.test(k)) {
          delete baseData.properties[k];
        } else if (typeof v === 'string') {
          baseData.properties[k] = redactTelemetryValue(v, env);
        }
      }
    }
  }
  return true;
}

function safeHostname(endpoint) {
  if (!endpoint) return 'azure-ai-foundry';
  try {
    return new URL(endpoint).host || 'azure-ai-foundry';
  } catch {
    return 'azure-ai-foundry';
  }
}

export class TelemetryService {
  constructor({ env = process.env, client = null, logger = console } = {}) {
    this.env = env;
    this.client = client;
    this.logger = logger;
    this.initialized = Boolean(client);
    this.active = Boolean(client);
    this.initReason = client ? 'injected-client' : 'not-initialized';
    this.cloudRole = (env.APPINSIGHTS_ROLE_NAME || env.OTEL_SERVICE_NAME || 'codelens-api').trim();
  }

  getConnectionString() {
    return (
      this.env.APPLICATIONINSIGHTS_CONNECTION_STRING ||
      this.env.APPINSIGHTS_INSTRUMENTATIONKEY ||
      ''
    ).trim();
  }

  isConfigured() {
    if (this.env.APPLICATIONINSIGHTS_ENABLED === 'false') return false;
    return Boolean(this.getConnectionString());
  }

  setClientForTesting(client) {
    this.client = client;
    this.initialized = Boolean(client);
    this.active = Boolean(client);
    this.initReason = client ? 'test-client' : 'disabled';
  }

  async init(appInsightsLoader = null) {
    if (this.client) {
      this.initialized = true;
      this.active = true;
      return this.getStatus();
    }

    if (this.env.APPLICATIONINSIGHTS_ENABLED === 'false') {
      this.initialized = true;
      this.active = false;
      this.initReason = 'disabled-by-env';
      return this.getStatus();
    }

    if (this.env.NODE_ENV === 'test' && !appInsightsLoader && this.env.APPLICATIONINSIGHTS_FORCE_IN_TEST !== 'true') {
      this.initialized = true;
      this.active = false;
      this.initReason = 'skipped-in-test';
      return this.getStatus();
    }

    const connString = this.getConnectionString();
    if (!connString) {
      this.initialized = true;
      this.active = false;
      this.initReason = 'connection-string-missing';
      return this.getStatus();
    }

    try {
      const mod = appInsightsLoader
        ? await appInsightsLoader()
        : await import('applicationinsights');
      const appInsights = mod.default || mod;

      appInsights
        .setup(connString)
        .setAutoCollectRequests(true)
        .setAutoCollectPerformance(true, true)
        .setAutoCollectExceptions(true)
        .setAutoCollectDependencies(true)
        .setAutoCollectConsole(false, false)
        .setSendLiveMetrics(this.env.APPLICATIONINSIGHTS_LIVE_METRICS === 'true')
        .setUseDiskRetryCaching(true);

      if (appInsights.defaultClient?.context?.tags && appInsights.defaultClient.context.keys?.cloudRole) {
        appInsights.defaultClient.context.tags[appInsights.defaultClient.context.keys.cloudRole] = this.cloudRole;
      }

      appInsights.defaultClient?.addTelemetryProcessor?.((envelope) =>
        scrubTelemetryEnvelope(envelope, this.env)
      );

      appInsights.start();
      this.client = appInsights.defaultClient || null;
      this.initialized = true;
      this.active = Boolean(this.client);
      this.initReason = this.active ? 'connected' : 'client-unavailable';
    } catch (err) {
      this.initialized = true;
      this.active = false;
      this.initReason = `init-failed:${err?.message || 'unknown'}`;
      this.logger.warn?.('[Telemetry Warning] Application Insights failed to initialize:', err?.message);
    }

    return this.getStatus();
  }

  getStatus() {
    return {
      provider: 'azure-application-insights',
      enabled: this.env.APPLICATIONINSIGHTS_ENABLED !== 'false',
      configured: this.isConfigured() || Boolean(this.client),
      active: this.active,
      cloudRole: this.cloudRole,
      reason: this.initReason
    };
  }

  trackAiRequest({
    requestId,
    assistantType = 'general',
    modelDeployment = 'unconfigured',
    apiMode = 'auto',
    endpoint = '',
    tier = 'free',
    status = 'ok',
    errorCode = null,
    httpStatus = 200,
    inputTokens = 0,
    outputTokens = 0,
    reasoningTokens = 0,
    totalTokens = 0,
    estimatedCostUsd = 0,
    latencyMs = 0,
    adaptedParameters = false
  } = {}) {
    if (!this.client) return false;

    const properties = {
      requestId: String(requestId || ''),
      assistantType: String(assistantType),
      modelDeployment: String(modelDeployment),
      apiMode: String(apiMode),
      tier: String(tier),
      status: String(status),
      errorCode: errorCode ? String(errorCode) : 'NONE',
      adaptedParameters: adaptedParameters ? 'true' : 'false'
    };

    const measurements = {
      latencyMs: Number(latencyMs) || 0,
      inputTokens: Number(inputTokens) || 0,
      outputTokens: Number(outputTokens) || 0,
      reasoningTokens: Number(reasoningTokens) || 0,
      totalTokens: Number(totalTokens) || (Number(inputTokens) + Number(outputTokens)),
      estimatedCostUsd: Number(estimatedCostUsd) || 0
    };

    try {
      this.client.trackEvent?.({
        name: 'CodeLens.AI.Request',
        properties,
        measurements
      });

      this.client.trackDependency?.({
        target: safeHostname(endpoint),
        name: `AzureAIFoundry.${modelDeployment}`,
        data: redactTelemetryValue(`${apiMode}:${assistantType}`, this.env),
        duration: Number(latencyMs) || 0,
        resultCode: Number(httpStatus) || (status === 'ok' ? 200 : 500),
        success: status === 'ok',
        dependencyTypeName: 'HTTP (Azure AI Foundry)',
        properties
      });

      this.client.trackMetric?.({ name: 'ai_latency_ms', value: measurements.latencyMs, properties });
      this.client.trackMetric?.({ name: 'ai_tokens_total', value: measurements.totalTokens, properties });
      this.client.trackMetric?.({ name: 'ai_estimated_cost_usd', value: measurements.estimatedCostUsd, properties });
      return true;
    } catch {
      return false;
    }
  }

  trackAiException(error, properties = {}) {
    if (!this.client || !error) return false;
    try {
      const sanitizedError = new Error(redactTelemetryValue(error.message || 'AI error', this.env));
      sanitizedError.name = error.code || error.name || 'AIError';

      const safeProps = {};
      for (const [k, v] of Object.entries(properties)) {
        if (!/prompt|code|password|secret|token|apikey|api_key|authorization|cookie/i.test(k)) {
          safeProps[k] = typeof v === 'string' ? redactTelemetryValue(v, this.env) : String(v);
        }
      }

      this.client.trackException?.({
        exception: sanitizedError,
        properties: safeProps
      });
      return true;
    } catch {
      return false;
    }
  }

  trackRagEvent({
    requestId,
    event,
    assistantType = 'shared',
    status = 'ok',
    resultCount = 0,
    retrievalLatencyMs = 0,
    embeddingLatencyMs = 0,
    errorCategory = null
  } = {}) {
    if (!this.client || !event) return false;
    try {
      this.client.trackEvent?.({
        name: `CodeLens.RAG.${event}`,
        properties: {
          requestId: String(requestId || ''),
          assistantType: String(assistantType),
          status: String(status),
          errorCategory: errorCategory ? String(errorCategory) : 'NONE'
        },
        measurements: {
          resultCount: Number(resultCount) || 0,
          retrievalLatencyMs: Number(retrievalLatencyMs) || 0,
          embeddingLatencyMs: Number(embeddingLatencyMs) || 0
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  trackAuditEvent({
    requestId,
    action,
    outcome = 'allowed',
    accountIdHash = null,
    assistantType = 'system',
    reason = null
  } = {}) {
    if (!action) return false;
    const entry = {
      event: 'security_audit',
      timestamp: new Date().toISOString(),
      requestId: String(requestId || ''),
      action: String(action),
      outcome: String(outcome),
      assistantType: String(assistantType),
      ...(accountIdHash ? { accountRef: String(accountIdHash).slice(0, 12) } : {}),
      ...(reason ? { reason: redactTelemetryValue(String(reason), this.env).slice(0, 120) } : {})
    };
    if (this.env.NODE_ENV !== 'test') {
      this.logger.info?.(JSON.stringify(entry));
    }
    this.client?.trackEvent?.({
      name: `CodeLens.Audit.${action}`,
      properties: entry
    });
    return true;
  }
}

export const telemetryService = new TelemetryService();

export async function initTelemetry(env = process.env) {
  telemetryService.env = env;
  return telemetryService.init();
}

export function getTelemetryStatus() {
  return telemetryService.getStatus();
}

export default telemetryService;

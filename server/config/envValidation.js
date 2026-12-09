/**
 * Centralized Startup & Environment Audit Utility
 * Validates critical runtime invariants at boot and reports boolean-only service readiness.
 * Never logs or returns secret values.
 */
import { getBillingConfig, validateGatewayEndpointUrl } from './billingConfig.js';
import { getAiDiagnostics } from './aiConfig.js';
import { getRagDiagnostics } from './ragConfig.js';
import { getSpeechDiagnostics } from './speechConfig.js';

function isRealEnvValue(val) {
  const v = String(val || '').trim();
  return Boolean(v && !/^(your-|replace-this|changeme|placeholder)/i.test(v));
}

export function getEnvironmentAudit(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const billing = getBillingConfig(env);
  const ai = getAiDiagnostics(env);
  const rag = getRagDiagnostics(env);
  const speech = getSpeechDiagnostics(env);

  const jwtSecret = String(env.JWT_SECRET || '').trim();
  const jwtStrong = Boolean(
    jwtSecret &&
    jwtSecret.length >= 32 &&
    !/replace-this|changeme|placeholder|example/i.test(jwtSecret)
  );

  const hasMongoUri = Boolean(String(env.MONGODB_URI || '').trim());
  const hasEmailSmtp = Boolean(
    (env.SMTP_HOST && env.SMTP_USER && (env.SMTP_PASS || env.GMAIL_APP_PASSWORD)) ||
    (env.EMAIL_FROM && env.GMAIL_APP_PASSWORD)
  );

  const oauth = {
    google: isRealEnvValue(env.GOOGLE_CLIENT_ID) && isRealEnvValue(env.GOOGLE_CLIENT_SECRET),
    github: isRealEnvValue(env.GITHUB_CLIENT_ID) && isRealEnvValue(env.GITHUB_CLIENT_SECRET),
    linkedin: isRealEnvValue(env.LINKEDIN_CLIENT_ID) && isRealEnvValue(env.LINKEDIN_CLIENT_SECRET)
  };

  const hasJudge0 = Boolean(String(env.JUDGE0_URL || '').trim());
  const hasAppInsights = Boolean(
    env.APPLICATIONINSIGHTS_ENABLED === 'true' &&
    String(env.APPLICATIONINSIGHTS_CONNECTION_STRING || env.APPINSIGHTS_INSTRUMENTATIONKEY || '').trim()
  );

  return {
    nodeEnv: env.NODE_ENV || 'development',
    production,
    urls: {
      frontendConfigured: Boolean(billing.appUrl),
      backendConfigured: Boolean(billing.apiBaseUrl),
      allowedOriginsConfigured: Boolean(String(env.ALLOWED_ORIGIN || billing.appUrl || '').trim())
    },
    database: {
      mongodbConfigured: hasMongoUri
    },
    auth: {
      jwtStrong,
      oauth
    },
    email: {
      configured: hasEmailSmtp
    },
    execution: {
      judge0Configured: hasJudge0
    },
    ai: {
      enabled: ai.enabled,
      configured: ai.configured,
      endpointValid: ai.endpointValid,
      deploymentValid: ai.deploymentValid
    },
    rag: {
      enabled: rag.enabled,
      configured: rag.configured,
      searchEndpointValid: rag.searchEndpointValid
    },
    speech: {
      enabled: speech.enabled,
      configured: speech.configured,
      regionValid: speech.regionValid,
      endpointValid: speech.endpointValid
    },
    billing: {
      razorpayEnabled: billing.razorpay.enabled,
      razorpayMode: billing.razorpay.mode,
      razorpayConfigured: billing.razorpay.configured,
      razorpayWebhookConfigured: billing.razorpay.webhookConfigured,
      razorpayCredentialsPresent: Boolean(
        billing.razorpay.keyId && billing.razorpay.keySecret && billing.razorpay.webhookSecret
      ),
      demoBilling: billing.demoBilling
    },
    monitoring: {
      appInsightsConfigured: hasAppInsights
    }
  };
}

export function validateStartupEnv(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const errors = [];
  const warnings = [];
  const audit = getEnvironmentAudit(env);
  const billing = getBillingConfig(env);

  if (production) {
    if (!audit.auth.jwtStrong) {
      errors.push('JWT_SECRET must be set to a strong random string (32+ chars) in production.');
    }
    if (!audit.database.mongodbConfigured) {
      errors.push('MONGODB_URI is required in production (local JSON fallback is disabled).');
    }
    const frontendErr = validateGatewayEndpointUrl(env.FRONTEND_URL || env.APP_URL, 'FRONTEND_URL / APP_URL', {
      production: true,
      required: true
    });
    if (frontendErr) errors.push(frontendErr);

    const backendUrlRaw = (env.BACKEND_URL || env.API_BASE_URL || '').trim();
    if (backendUrlRaw) {
      const backendErr = validateGatewayEndpointUrl(backendUrlRaw, 'BACKEND_URL / API_BASE_URL', {
        production: true,
        required: false
      });
      if (backendErr) errors.push(backendErr);
    }

    if (billing.razorpay.enabled) {
      if (!billing.razorpay.keyId) errors.push('RAZORPAY_KEY_ID is required in production.');
      if (!billing.razorpay.keySecret) errors.push('RAZORPAY_KEY_SECRET is required in production.');
      if (!billing.razorpay.webhookSecret) errors.push('RAZORPAY_WEBHOOK_SECRET is required in production.');
    }
  } else {
    if (!audit.auth.jwtStrong) warnings.push('JWT_SECRET is missing or weak; temporary development secret may be used.');
    if (!audit.database.mongodbConfigured) warnings.push('MONGODB_URI is not set; using local JSON store.');
  }

  if (audit.rag.enabled && !audit.rag.configured) {
    warnings.push('RAG_ENABLED=true but Azure AI Search credentials (AZURE_AI_SEARCH_ENDPOINT / AZURE_AI_SEARCH_API_KEY) are missing; RAG will degrade cleanly to fallback mode.');
  }
  if (!audit.execution.judge0Configured) {
    warnings.push('JUDGE0_URL is not configured; Interview coding assessments will fail closed with 503 until Judge0 is reachable.');
  }
  if (audit.speech.enabled && !audit.speech.configured) {
    warnings.push('AZURE_SPEECH_ENABLED=true without AZURE_SPEECH_KEY/REGION; Voice mode will remain disabled cleanly.');
  }
  if (billing.razorpay.enabled && !audit.billing.razorpayConfigured && !billing.demoBilling) {
    warnings.push('RAZORPAY_ENABLED=true but Razorpay API keys (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured.');
  }
  if (billing.razorpay.configured && !billing.razorpay.webhookConfigured) {
    warnings.push('RAZORPAY_WEBHOOK_SECRET is not set; Razorpay webhook endpoint will reject deliveries until configured.');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    audit
  };
}

export default {
  getEnvironmentAudit,
  validateStartupEnv
};

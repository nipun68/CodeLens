/**
 * Centralized Payment (Razorpay), Tax & Invoice Configuration
 * Never invent GSTINs, tax registration, or live gateway compliance status.
 * Never silently fall back to localhost in production.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname || '').toLowerCase());
}

export function validateGatewayEndpointUrl(rawUrl, fieldName, { production = false, required = true } = {}) {
  const value = String(rawUrl || '').trim();
  if (!value) {
    return required ? `${fieldName} is required.` : null;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return `${fieldName} is not a valid URL.`;
  }
  if (production) {
    if (parsed.protocol !== 'https:') {
      return `${fieldName} must use HTTPS in production.`;
    }
    if (isLoopbackHost(parsed.hostname)) {
      return `${fieldName} cannot use localhost or loopback addresses in production.`;
    }
  } else {
    const isLocal = isLoopbackHost(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      return `${fieldName} must use HTTPS (HTTP is permitted only for localhost in non-production).`;
    }
  }
  return null;
}

export function getBillingConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const rawFrontendUrl = (env.FRONTEND_URL || env.APP_URL || '').trim();
  const rawBackendUrl = (env.BACKEND_URL || env.API_BASE_URL || '').trim();

  const appUrl = (rawFrontendUrl || (!production ? 'http://localhost:5173' : '')).replace(/\/+$/, '');
  const apiBaseUrl = (rawBackendUrl || (!production ? `http://localhost:${Number(env.PORT) || 3001}` : '')).replace(/\/+$/, '');

  // Razorpay configuration (sole active payment gateway)
  const keyId = (env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const configured = Boolean(keyId && keySecret);
  const explicitEnabled = env.RAZORPAY_ENABLED;
  const enabled = explicitEnabled === 'false' ? false : (configured || explicitEnabled === 'true');

  const mode = keyId.startsWith('rzp_live_')
    ? 'live'
    : keyId.startsWith('rzp_test_')
      ? 'test'
      : (production ? 'live' : 'test');

  const razorpay = {
    enabled,
    configured,
    mode,
    keyId,
    keySecret,
    webhookSecret,
    webhookConfigured: Boolean(webhookSecret),
    webhookMaxAgeMs: Number(env.RAZORPAY_WEBHOOK_MAX_AGE_MS || 5 * 60 * 1000),
    gracePeriodDays: Math.max(0, Number(env.RAZORPAY_GRACE_PERIOD_DAYS ?? 3)),
    requestTimeoutMs: Math.max(2000, Number(env.RAZORPAY_TIMEOUT_MS || 15000))
  };

  // Tax & Business Entity Configuration (never fabricate GSTIN or address)
  const businessGstin = (env.BUSINESS_GSTIN || '').trim().toUpperCase();
  const taxEnabled = env.TAX_ENABLED === 'true';
  const rawTaxRate = Number(env.TAX_RATE_PERCENT || 0);
  const taxRatePercent = Number.isFinite(rawTaxRate) && rawTaxRate >= 0 && rawTaxRate <= 100 ? rawTaxRate : 0;
  const rawCessRate = Number(env.TAX_CESS_PERCENT || 0);
  const taxCessPercent = Number.isFinite(rawCessRate) && rawCessRate >= 0 && rawCessRate <= 100 ? rawCessRate : 0;
  const taxMode = String(env.TAX_MODE || 'inclusive').trim().toLowerCase() === 'exclusive' ? 'exclusive' : 'inclusive';
  const isGstTaxInvoiceEligible = Boolean(taxEnabled && businessGstin && taxRatePercent > 0);
  const rawWebsiteUrl = (env.BUSINESS_WEBSITE || rawFrontendUrl || (!production ? 'http://localhost:5173' : '')).trim().replace(/\/+$/, '');
  const websiteUrl = production && rawWebsiteUrl && validateGatewayEndpointUrl(rawWebsiteUrl, 'BUSINESS_WEBSITE', { production: true, required: false })
    ? ''
    : rawWebsiteUrl;

  const invoice = {
    businessName: (env.BUSINESS_NAME || 'CodeLens').trim(),
    businessLegalName: (env.BUSINESS_LEGAL_NAME || env.BUSINESS_NAME || 'CodeLens').trim(),
    businessAddress: (env.BUSINESS_ADDRESS || '').trim(),
    businessState: (env.BUSINESS_STATE || '').trim(),
    businessStateCode: (env.BUSINESS_STATE_CODE || '').trim(),
    businessCountry: (env.BUSINESS_COUNTRY || 'IN').trim().toUpperCase(),
    businessGstin,
    taxEnabled,
    taxMode,
    taxRatePercent,
    taxCessPercent,
    taxSacCode: (env.TAX_SAC_CODE || '').trim(),
    isGstTaxInvoiceEligible,
    websiteUrl,
    supportEmail: (env.BUSINESS_SUPPORT_EMAIL || env.EMAIL_FROM || 'codelens044@gmail.com').replace(/^.*<([^>]+)>$/, '$1').trim(),
    invoiceTerms: (env.INVOICE_TERMS || 'Subscription fee is billed per selected billing interval. Contact support for billing inquiries or refund requests.').trim(),
    storageDir: env.INVOICE_STORAGE_DIR || 'data/invoices'
  };

  const stripeConfigured = Boolean(env.STRIPE_SECRET_KEY);
  const demoBilling = !stripeConfigured && !razorpay.configured && !production && env.DEMO_BILLING === 'true';

  return {
    production,
    appUrl,
    apiBaseUrl,
    demoBilling,
    stripeConfigured,
    razorpay,
    invoice
  };
}

/**
 * Validates Razorpay configuration for the current runtime environment.
 * Returns { valid, errors, config } without revealing secret values.
 */
export function validateRazorpayConfig(env = process.env) {
  const config = getBillingConfig(env);
  const errors = [];

  if (!config.razorpay.enabled) {
    return { valid: true, errors, config };
  }

  const { production, razorpay, appUrl, apiBaseUrl } = config;

  if (razorpay.keyId && !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(razorpay.keyId)) {
    errors.push('RAZORPAY_KEY_ID must start with rzp_test_ or rzp_live_.');
  }

  if (production) {
    if (!razorpay.keyId) errors.push('RAZORPAY_KEY_ID is required in production.');
    if (!razorpay.keySecret) errors.push('RAZORPAY_KEY_SECRET is required in production.');
    if (!razorpay.webhookSecret) errors.push('RAZORPAY_WEBHOOK_SECRET is required in production.');

    if (appUrl) {
      const feErr = validateGatewayEndpointUrl(appUrl, 'FRONTEND_URL/APP_URL', { production: true, required: false });
      if (feErr) errors.push(feErr);
    } else {
      errors.push('FRONTEND_URL (or APP_URL) is required in production.');
    }

    if (apiBaseUrl) {
      const beErr = validateGatewayEndpointUrl(apiBaseUrl, 'BACKEND_URL/API_BASE_URL', { production: true, required: false });
      if (beErr) errors.push(beErr);
    }
  } else if (razorpay.enabled && !razorpay.configured && env.DEMO_BILLING !== 'true') {
    if (!razorpay.keyId) errors.push('RAZORPAY_KEY_ID is missing.');
    if (!razorpay.keySecret) errors.push('RAZORPAY_KEY_SECRET is missing.');
  }

  return { valid: errors.length === 0, errors, config };
}

export function assertRazorpayConfig(env = process.env, { requireWebhookSecret = false } = {}) {
  const result = validateRazorpayConfig(env);
  const errors = [...result.errors];
  if (!result.config.razorpay.configured) {
    if (!errors.some(e => e.includes('RAZORPAY_KEY_ID'))) {
      errors.push('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be configured.');
    }
  }
  if (requireWebhookSecret && !result.config.razorpay.webhookSecret) {
    if (!errors.some(e => e.includes('RAZORPAY_WEBHOOK_SECRET'))) {
      errors.push('RAZORPAY_WEBHOOK_SECRET is required for webhook signature verification.');
    }
  }
  if (errors.length > 0 || !result.config.razorpay.enabled) {
    const err = new Error(
      !result.config.razorpay.enabled
        ? 'Razorpay billing is disabled on this server.'
        : `Razorpay configuration error: ${errors.join(' ')}`
    );
    err.status = 503;
    err.code = 'RAZORPAY_NOT_CONFIGURED';
    err.validationErrors = errors;
    err.expose = true;
    throw err;
  }
  return result.config;
}

export default getBillingConfig;

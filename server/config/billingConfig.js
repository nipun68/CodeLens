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

/**
 * Centralized Subscription Plan, INR Currency Conversion & Entitlement Configuration
 * Product owners configure pricing, currencies, quotas, and quota periods via env.
 * Never hardcode conflicting pricing or calculate payable amounts in frontend components.
 */

const parseIntWithFallback = (val, fallback, min = 0) => {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
};

const VALID_PERIODS = new Set(['lifetime', 'daily', 'monthly', 'yearly']);

function normalizePeriod(val, fallback) {
  const cleaned = String(val || '').trim().toLowerCase();
  return VALID_PERIODS.has(cleaned) ? cleaned : fallback;
}

/**
 * Single centralized conversion from INR rupees to paise (smallest INR currency unit).
 * Never pass already-converted paise values into this function.
 */
export function convertRupeesToPaise(amountInRupees) {
  if (
    typeof amountInRupees !== 'number' ||
    !Number.isFinite(amountInRupees) ||
    amountInRupees <= 0
  ) {
    const err = new Error('Invalid payment amount: amountInRupees must be a positive finite number.');
    err.status = 400;
    err.code = 'INVALID_PAYMENT_AMOUNT';
    err.expose = true;
    throw err;
  }
  return Math.round(amountInRupees * 100);
}

export function convertPaiseToRupees(amountInPaise) {
  if (
    typeof amountInPaise !== 'number' ||
    !Number.isFinite(amountInPaise) ||
    amountInPaise < 0
  ) {
    const err = new Error('Invalid payment amount in paise.');
    err.status = 400;
    err.code = 'INVALID_PAYMENT_AMOUNT';
    err.expose = true;
    throw err;
  }
  return Number((amountInPaise / 100).toFixed(2));
}

export const SUBSCRIPTION_PLANS = Object.freeze({
  free: Object.freeze({
    planId: 'free',
    tier: 'free',
    name: 'CodeLens Free',
    amountInRupees: 0,
    amountInPaise: 0,
    currency: 'INR',
    billingInterval: 'forever'
  }),
  pro: Object.freeze({
    planId: 'pro_monthly',
    tier: 'pro',
    name: 'CodeLens Pro (Monthly)',
    amountInRupees: 199,
    amountInPaise: convertRupeesToPaise(199),
    currency: 'INR',
    billingInterval: 'monthly'
  }),
  proMax: Object.freeze({
    planId: 'pro_max_monthly',
    tier: 'pro_max',
    name: 'CodeLens Pro Max (Monthly)',
    amountInRupees: 499,
    amountInPaise: convertRupeesToPaise(499),
    currency: 'INR',
    billingInterval: 'monthly'
  })
});

function resolveRupeeAndPaiseFromEnv(rupeeEnv, minorEnv, defaultRupees) {
  if (rupeeEnv !== undefined && rupeeEnv !== null && String(rupeeEnv).trim() !== '') {
    const parsedRupees = Number(rupeeEnv);
    if (Number.isFinite(parsedRupees) && parsedRupees > 0) {
      return {
        amountInRupees: Number(parsedRupees.toFixed(2)),
        amountInPaise: convertRupeesToPaise(parsedRupees)
      };
    }
  }
  if (minorEnv !== undefined && minorEnv !== null && String(minorEnv).trim() !== '') {
    const parsedMinor = Number(minorEnv);
    if (Number.isInteger(parsedMinor) && parsedMinor > 0) {
      return {
        amountInRupees: convertPaiseToRupees(parsedMinor),
        amountInPaise: parsedMinor
      };
    }
  }
  return {
    amountInRupees: defaultRupees,
    amountInPaise: convertRupeesToPaise(defaultRupees)
  };
}

export function getPlansConfig(env = process.env) {
  const defaultCurrency = env.BILLING_CURRENCY
    ? env.BILLING_CURRENCY.trim().toUpperCase()
    : 'INR';

  const currency = ['USD', 'INR'].includes(defaultCurrency) ? defaultCurrency : 'INR';
  const currencySymbol = currency === 'INR' ? '₹' : '$';

  const proPricing = resolveRupeeAndPaiseFromEnv(
    env.PRO_MONTHLY_PRICE_INR,
    env.PRO_MONTHLY_PRICE_MINOR,
    SUBSCRIPTION_PLANS.pro.amountInRupees
  );
  const proMaxPricing = resolveRupeeAndPaiseFromEnv(
    env.PRO_MAX_MONTHLY_PRICE_INR,
    env.PRO_MAX_MONTHLY_PRICE_MINOR,
    SUBSCRIPTION_PLANS.proMax.amountInRupees
  );
  const planVersion = (env.PLAN_CONFIG_VERSION || '2026.2').trim();

  // Shared AI quota policies across XYZ Help Bot + AI Mentor (configurable per tier & period)
  const freeSharedLimit = parseIntWithFallback(env.AI_FREE_QUOTA ?? env.AI_FREE_MENTOR_QUOTA, 2, 0);
  const freeSharedPeriod = normalizePeriod(env.AI_FREE_PERIOD ?? env.AI_FREE_MENTOR_PERIOD, 'monthly');
  const proSharedLimit = parseIntWithFallback(env.AI_PRO_QUOTA ?? env.AI_PRO_MENTOR_QUOTA, 200, 1);
  const proSharedPeriod = normalizePeriod(env.AI_PRO_PERIOD ?? env.AI_PRO_MENTOR_PERIOD, 'monthly');
  const proMaxSharedLimit = parseIntWithFallback(env.AI_PRO_MAX_QUOTA, 1000, 1);
  const proMaxSharedPeriod = normalizePeriod(env.AI_PRO_MAX_PERIOD, 'monthly');

  const buildSharedQuotaSpec = (limit, period) => ({
    shared: { limit, period },
    mentor: { limit, period, shared: true },
    xyz: { limit, period, shared: true }
  });

  const freePlan = {
    planId: 'free',
    tier: 'free',
    name: 'CodeLens Free',
    description: 'A focused place to find your rhythm.',
    amountInRupees: 0,
    amountInPaise: 0,
    priceMinor: 0,
    currency,
    currencySymbol,
    interval: 'forever',
    active: true,
    version: planVersion,
    aiQuota: buildSharedQuotaSpec(freeSharedLimit, freeSharedPeriod),
    entitlements: {
      analysesPerDay: parseIntWithFallback(env.FREE_ANALYSES_PER_DAY, 10, 1),
      maxSnippets: parseIntWithFallback(env.FREE_MAX_SNIPPETS, 5, 1),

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
    interviewer: { limit, period, shared: true },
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
      maxCustomTopics: 0,
      customTopics: false,
      basicExecution: true,
      basicTrace: true,
      maxTraceSteps: parseIntWithFallback(env.FREE_MAX_TRACE_STEPS, 400, 50),
      basicAlgorithmOverview: true,
      basicVisualizers: true,
      visualizers: ['array'],
      advancedVisualizers: false,
      advancedAlgorithmVisualization: false,
      advancedTracing: false,
      callStackVisualization: false,
      memoryVisualization: false,
      detailedVariableInspection: false,
      advancedComplexityAnalysis: false,
      advancedCodeQualityAnalysis: false,
      aiChatBasic: freeSharedLimit > 0,
      aiCodeExplanation: freeSharedLimit > 0,
      aiBugDetection: freeSharedLimit > 0,
      aiBasicSuggestions: freeSharedLimit > 0,
      aiCodeOptimization: false,
      aiRefactoring: false,
      aiPerformanceAnalysis: false,
      aiAlternativeAlgorithms: false,
      aiMultipleOptimizationStrategies: false,
      maxOptimizationStrategies: 0,
      priorityAiProcessing: false,
      detailedMemoryAndExecutionAnalysis: false,
      aiMentor: freeSharedLimit > 0,
      aiMentorAdvanced: false,
      xyzHelpBot: freeSharedLimit > 0,
      careerGoalMode: true,
      careerGoalAdvanced: false,
      companyGoalMode: false,
      learningAnalytics: false,
      interviewPrepAdvanced: false
    }
  };

  const proMonthly = {
    planId: 'pro_monthly',
    tier: 'pro',
    name: 'CodeLens Pro (Monthly)',
    description: 'More space for the things you’ll figure out.',
    amountInRupees: proPricing.amountInRupees,
    amountInPaise: proPricing.amountInPaise,
    priceMinor: proPricing.amountInPaise,
    currency,
    currencySymbol,
    interval: 'monthly',
    active: env.PRO_MONTHLY_ACTIVE !== 'false',
    version: planVersion,
    priceConfigured: proPricing.amountInPaise > 0,
    aiQuota: buildSharedQuotaSpec(proSharedLimit, proSharedPeriod),
    entitlements: {
      analysesPerDay: parseIntWithFallback(env.PRO_ANALYSES_PER_DAY, 100, 1),
      maxSnippets: parseIntWithFallback(env.PRO_MAX_SNIPPETS, 500, 1),
      maxCustomTopics: parseIntWithFallback(env.PRO_MAX_TOPICS, 30, 1),
      customTopics: true,
      basicExecution: true,
      basicTrace: true,
      maxTraceSteps: parseIntWithFallback(env.PRO_MAX_TRACE_STEPS, 1500, 100),
      basicAlgorithmOverview: true,
      basicVisualizers: true,
      visualizers: ['array', 'stack', 'queue', 'linked_list', 'heap', 'tree', 'graph'],
      advancedVisualizers: true,
      advancedAlgorithmVisualization: true,
      advancedTracing: true,
      callStackVisualization: true,
      memoryVisualization: true,
      detailedVariableInspection: true,
      advancedComplexityAnalysis: true,
      advancedCodeQualityAnalysis: true,
      aiChatBasic: true,
      aiCodeExplanation: true,
      aiBugDetection: true,
      aiBasicSuggestions: true,
      aiCodeOptimization: true,
      aiRefactoring: true,
      aiPerformanceAnalysis: true,
      aiAlternativeAlgorithms: true,
      aiMultipleOptimizationStrategies: false,
      maxOptimizationStrategies: 1,
      priorityAiProcessing: false,
      detailedMemoryAndExecutionAnalysis: false,
      aiMentor: true,
      aiMentorAdvanced: true,
      xyzHelpBot: true,
      careerGoalMode: true,
      careerGoalAdvanced: true,
      companyGoalMode: true,
      learningAnalytics: true,
      interviewPrepAdvanced: true
    }
  };

  const proMaxMonthly = {
    ...proMonthly,
    planId: 'pro_max_monthly',
    tier: 'pro_max',
    name: 'CodeLens Pro Max (Monthly)',
    description: 'Priority AI intelligence, multi-strategy optimization & deep execution telemetry.',
    amountInRupees: proMaxPricing.amountInRupees,
    amountInPaise: proMaxPricing.amountInPaise,
    priceMinor: proMaxPricing.amountInPaise,
    interval: 'monthly',
    active: env.PRO_MAX_ACTIVE !== 'false',
    priceConfigured: proMaxPricing.amountInPaise > 0,
    aiQuota: buildSharedQuotaSpec(proMaxSharedLimit, proMaxSharedPeriod),
    entitlements: {
      ...proMonthly.entitlements,
      analysesPerDay: parseIntWithFallback(env.PRO_MAX_ANALYSES_PER_DAY, 500, 1),
      maxSnippets: parseIntWithFallback(env.PRO_MAX_MAX_SNIPPETS, 2000, 1),
      maxCustomTopics: parseIntWithFallback(env.PRO_MAX_TOPICS_LIMIT, 100, 1),
      maxTraceSteps: parseIntWithFallback(env.PRO_MAX_MAX_TRACE_STEPS, 5000, 200),
      aiMultipleOptimizationStrategies: true,
      maxOptimizationStrategies: 3,
      priorityAiProcessing: true,
      detailedMemoryAndExecutionAnalysis: true
    }
  };

  return {
    version: planVersion,
    currency,
    currencySymbol,
    plans: {
      free: freePlan,
      pro_monthly: proMonthly,
      pro_max_monthly: proMaxMonthly
    },
    quotaPolicies: {
      free: { limit: freeSharedLimit, period: freeSharedPeriod },
      pro: { limit: proSharedLimit, period: proSharedPeriod },
      pro_max: { limit: proMaxSharedLimit, period: proMaxSharedPeriod }
    },
    list: [freePlan, proMonthly, proMaxMonthly]
  };
}

export function getQuotaPolicyForTier(tier = 'free', env = process.env) {
  const cfg = getPlansConfig(env);
  if (tier === 'pro_max') return cfg.quotaPolicies.pro_max;
  if (tier === 'pro') return cfg.quotaPolicies.pro;
  return cfg.quotaPolicies.free;
}

export function resolvePlanBySelection(tierOrPlanId, interval = 'monthly', env = process.env) {
  const cfg = getPlansConfig(env);
  const key = String(tierOrPlanId || '').trim().toLowerCase();
  if (key === 'free') return cfg.plans.free;
  if (key === 'pro' || key === 'pro_monthly') return cfg.plans.pro_monthly;
  if (key === 'pro_max' || key === 'promax' || key === 'pro_max_monthly') {
    return cfg.plans.pro_max_monthly;
  }
  return null;
}

export default getPlansConfig;

const VALID_REGION = /^[a-z0-9-]{2,40}$/i;
const VALID_LOCALE = /^[a-z]{2,3}-[A-Z]{2}$/;

const parseIntWithFallback = (val, fallback, min = 0) => {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
};

function normalizeSpeechEndpoint(rawUrl = '') {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) return { endpoint: '', host: '', valid: true };
  try {
    const parsed = new URL(cleaned);
    const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
    if ((parsed.protocol !== 'https:' && !localHttp) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return { endpoint: '', host: '', valid: false };
    }
    const strippedPath = parsed.pathname
      .replace(/\/sts\/v1\.0\/issueToken$/i, '')
      .replace(/\/tts\/cognitiveservices\/v1$/i, '')
      .replace(/\/cognitiveservices\/v1$/i, '')
      .replace(/\/+$/, '');
    return { endpoint: `${parsed.origin}${strippedPath}`, host: parsed.host.toLowerCase(), valid: true };
  } catch {
    return { endpoint: '', host: '', valid: false };
  }
}

function resolveSpeechUrls({ endpoint, host, region, regionValid }) {
  if (!endpoint) {
    return {
      stsUrl: regionValid ? `https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken` : '',
      ttsUrl: regionValid ? `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1` : '',
      customSpeechEndpoint: null
    };
  }
  if (/^[a-z0-9-]+\.api\.cognitive\.microsoft\.com$/i.test(host)) {
    const effectiveRegion = regionValid ? region : host.split('.')[0];
    return {
      stsUrl: `${endpoint}/sts/v1.0/issueToken`,
      ttsUrl: `https://${effectiveRegion}.tts.speech.microsoft.com/cognitiveservices/v1`,
      customSpeechEndpoint: null
    };
  }
  if (/^[a-z0-9-]+\.tts\.speech\.microsoft\.com$/i.test(host)) {
    const effectiveRegion = regionValid ? region : host.split('.')[0];
    return {
      stsUrl: `https://${effectiveRegion}.api.cognitive.microsoft.com/sts/v1.0/issueToken`,
      ttsUrl: `${endpoint}/cognitiveservices/v1`,
      customSpeechEndpoint: null
    };
  }
  if (/\.cognitiveservices\.azure\.com$/i.test(host)) {
    return {
      stsUrl: `${endpoint}/sts/v1.0/issueToken`,
      ttsUrl: `${endpoint}/tts/cognitiveservices/v1`,
      customSpeechEndpoint: endpoint
    };
  }
  return {
    stsUrl: `${endpoint}/sts/v1.0/issueToken`,
    ttsUrl: `${endpoint}/cognitiveservices/v1`,
    customSpeechEndpoint: endpoint
  };
}

export function getSpeechConfig(env = process.env) {
  const enabled = env.AZURE_SPEECH_ENABLED !== 'false';
  const apiKey = String(env.AZURE_SPEECH_KEY || '').trim();
  const region = String(env.AZURE_SPEECH_REGION || '').trim().toLowerCase();
  const regionValid = VALID_REGION.test(region);
  const { endpoint, host, valid: endpointValid } = normalizeSpeechEndpoint(env.AZURE_SPEECH_ENDPOINT);
  const rawLocale = String(env.AZURE_SPEECH_LOCALE || 'en-US').trim();
  const locale = VALID_LOCALE.test(rawLocale) ? rawLocale : 'en-US';
  const defaultVoice = String(env.AZURE_SPEECH_VOICE || '').trim();
  const tokenTtlSeconds = Math.min(540, Math.max(60, parseIntWithFallback(env.AZURE_SPEECH_TOKEN_TTL_SECONDS, 540, 60)));
  const { stsUrl, ttsUrl, customSpeechEndpoint } = resolveSpeechUrls({ endpoint, host, region, regionValid });

  return {
    enabled,
    apiKey,
    region,
    regionValid,
    endpoint,
    endpointValid,
    customSpeechEndpoint,
    locale,
    defaultVoice,
    tokenTtlSeconds,
    stsUrl,
    ttsUrl,
    proQuota: parseIntWithFallback(env.AZURE_SPEECH_PRO_QUOTA, 120, 1),
    proMaxQuota: parseIntWithFallback(env.AZURE_SPEECH_PRO_MAX_QUOTA, 600, 1),
    configured: Boolean(enabled && apiKey && regionValid && endpointValid)
  };
}

export function getSpeechDiagnostics(env = process.env) {
  const cfg = getSpeechConfig(env);
  let endpointHost = null;
  if (cfg.endpoint && cfg.endpointValid) {
    try { endpointHost = new URL(cfg.endpoint).host; } catch {}
  }
  return {
    enabled: cfg.enabled,
    configured: cfg.configured,
    region: cfg.regionValid ? cfg.region : null,
    regionValid: cfg.regionValid,
    endpointValid: cfg.endpointValid,
    endpointHost,
    locale: cfg.locale
  };
}

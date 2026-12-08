import { getSpeechConfig } from '../config/speechConfig.js';

export const INTERVIEW_VOICES = Object.freeze([
  { id: 'en-US-AvaMultilingualNeural', name: 'Ava', gender: 'female', locale: 'en-US', style: 'Warm & conversational' },
  { id: 'en-US-JennyNeural', name: 'Jenny', gender: 'female', locale: 'en-US', style: 'Clear & structured' },
  { id: 'en-US-AndrewMultilingualNeural', name: 'Andrew', gender: 'male', locale: 'en-US', style: 'Composed & natural' },
  { id: 'en-US-GuyNeural', name: 'Guy', gender: 'male', locale: 'en-US', style: 'Direct & measured' }
]);

const VOICE_MAP = new Map(INTERVIEW_VOICES.map(v => [v.id, v]));
const speechError = (status, message, code) => Object.assign(new Error(message), { status, code, expose: true });

export function resolveVoice(voiceId) {
  if (!voiceId) return INTERVIEW_VOICES[0];
  const found = VOICE_MAP.get(String(voiceId).trim());
  if (!found) throw speechError(400, 'Select a supported neural voice.', 'INVALID_VOICE');
  return found;
}

export function escapeXml(text = '') {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function mapProviderFailure(status, upstreamCode = null) {
  let err;
  if (status === 401 || status === 403) err = speechError(503, 'Speech provider authentication failed.', 'SPEECH_AUTH_ERROR');
  else if (status === 429) err = speechError(429, 'Speech service is temporarily rate-limited. Switch to text or retry shortly.', 'SPEECH_RATE_LIMITED');
  else err = speechError(503, 'Speech service unavailable. Continue in text mode or retry.', 'SPEECH_UNAVAILABLE');
  err.upstreamStatus = status;
  if (upstreamCode) err.upstreamCode = upstreamCode;
  return err;
}

function safeHost(urlStr = '') {
  try { return new URL(urlStr).host; } catch { return 'unknown'; }
}

function sanitizeDiagnosticText(rawText = '', apiKey = '') {
  let cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (apiKey && apiKey.length >= 6) cleaned = cleaned.split(apiKey).join('[REDACTED]');
  return cleaned
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(api-key|Ocp-Apim-Subscription-Key|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .slice(0, 200);
}

async function parseUpstreamFailure(res, apiKey) {
  const rawText = await res.text().catch(() => '');
  let providerCode = null;
  let providerMessage = '';
  try {
    const parsed = rawText ? JSON.parse(rawText) : null;
    providerCode = parsed?.error?.code || parsed?.code || null;
    providerMessage = parsed?.error?.message || parsed?.message || '';
  } catch {
    providerMessage = rawText;
  }
  return {
    httpStatus: res.status,
    providerCode: providerCode ? String(providerCode).slice(0, 64) : String(res.status),
    providerMessage: sanitizeDiagnosticText(providerMessage || res.statusText || '', apiKey)
  };
}

function assertConfigured(cfg) {
  if (!cfg.enabled) throw speechError(503, 'Voice mode is disabled by configuration.', 'SPEECH_DISABLED');
  if (!cfg.configured) throw speechError(503, 'Azure AI Speech is not configured. Continue in text mode.', 'SPEECH_NOT_CONFIGURED');
}

export class AzureSpeechProvider {
  constructor({ env = process.env, fetchImpl = fetch, logger = console } = {}) {
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
  }

  logDiagnostic(details = {}) {
    if (this.env.NODE_ENV === 'test' && this.logger === console) return;
    this.logger?.warn?.(JSON.stringify({
      event: 'speech_provider_diagnostic',
      timestamp: new Date().toISOString(),
      ...details
    }));
  }

  async issueToken({ signal } = {}) {
    const cfg = getSpeechConfig(this.env);
    assertConfigured(cfg);
    const start = Date.now();
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
    let res;
    try {
      res = await this.fetchImpl(cfg.stsUrl, {
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': cfg.apiKey, 'Content-Length': '0' },
        signal: requestSignal
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      const code = err?.name === 'TimeoutError' ? 'SPEECH_TIMEOUT' : 'SPEECH_UNAVAILABLE';
      this.logDiagnostic({ operation: 'sts_token', endpointHost: safeHost(cfg.stsUrl), region: cfg.region, httpStatus: null, providerCode: code, durationMs: Date.now() - start });
      if (err?.name === 'TimeoutError') throw speechError(504, 'Speech authorization timed out. Continue in text mode.', 'SPEECH_TIMEOUT');
      throw speechError(503, 'Speech service unreachable. Continue in text mode.', 'SPEECH_UNAVAILABLE');
    }
    if (!res.ok) {
      const diag = await parseUpstreamFailure(res, cfg.apiKey);
      this.logDiagnostic({ operation: 'sts_token', endpointHost: safeHost(cfg.stsUrl), region: cfg.region, ...diag, durationMs: Date.now() - start });
      throw mapProviderFailure(res.status, diag.providerCode);
    }
    const token = (await res.text().catch(() => '')).trim();
    if (!token) throw speechError(503, 'Speech authorization returned an empty token.', 'SPEECH_UNAVAILABLE');
    return {
      token,
      region: cfg.region,
      endpoint: cfg.customSpeechEndpoint || null,
      locale: cfg.locale,
      expiresInSeconds: cfg.tokenTtlSeconds,
      latencyMs: Date.now() - start
    };
  }

  async synthesizeSpeech({ text, voiceId, signal } = {}) {
    const cfg = getSpeechConfig(this.env);
    assertConfigured(cfg);
    const voice = resolveVoice(voiceId || cfg.defaultVoice);
    const cleanText = String(text || '').trim();
    if (!cleanText || cleanText.length > 1600) {
      throw speechError(400, 'Spoken prompt must contain 1–1600 characters.', 'INVALID_SPEECH_TEXT');
    }
    const ssml = `<speak version="1.0" xml:lang="${voice.locale}"><voice name="${voice.id}"><prosody rate="1.0">${escapeXml(cleanText)}</prosody></voice></speak>`;
    const start = Date.now();
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
    let res;
    try {
      res = await this.fetchImpl(cfg.ttsUrl, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': cfg.apiKey,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          'User-Agent': 'CodeLens-InterviewStudio'
        },
        body: ssml,
        signal: requestSignal
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      const code = err?.name === 'TimeoutError' ? 'SPEECH_TIMEOUT' : 'SPEECH_UNAVAILABLE';
      this.logDiagnostic({ operation: 'tts', endpointHost: safeHost(cfg.ttsUrl), region: cfg.region, voiceId: voice.id, httpStatus: null, providerCode: code, durationMs: Date.now() - start });
      if (err?.name === 'TimeoutError') throw speechError(504, 'Speech synthesis timed out. Read the prompt on screen.', 'SPEECH_TIMEOUT');
      throw speechError(503, 'Speech synthesis unavailable. Read the prompt on screen.', 'SPEECH_UNAVAILABLE');
    }
    if (!res.ok) {
      const diag = await parseUpstreamFailure(res, cfg.apiKey);
      this.logDiagnostic({ operation: 'tts', endpointHost: safeHost(cfg.ttsUrl), region: cfg.region, voiceId: voice.id, ...diag, durationMs: Date.now() - start });
      throw mapProviderFailure(res.status, diag.providerCode);
    }
    const audioBuffer = Buffer.from(await res.arrayBuffer());
    if (!audioBuffer.length) throw speechError(503, 'Speech synthesis returned empty audio.', 'SPEECH_UNAVAILABLE');
    return {
      audioBuffer,
      contentType: 'audio/mpeg',
      voiceId: voice.id,
      latencyMs: Date.now() - start
    };
  }
}

import { randomUUID } from 'node:crypto';
import { getAiConfig, normalizeAzureBaseEndpoint } from '../config/aiConfig.js';
import { telemetryService as defaultTelemetry } from './telemetryService.js';

const RETRYABLE_HTTP_STATUS = new Set([429, 502, 503, 504]);
const ALLOWED_REASONING_EFFORTS = new Set(['minimal', 'low', 'medium', 'high']);
const ALLOWED_MESSAGE_ROLES = new Set(['system', 'developer', 'user', 'assistant']);
const modelCapabilityCache = new Map();

function sanitizeDiagMessage(msg = '', env = process.env) {
  return sanitizeAiOutput(String(msg || ''), env)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 240);
}

/**
 * Extracts assistant text across Azure OpenAI string content, content-part arrays,
 * or Responses-style payloads without throwing on alternative valid shapes.
 */
export function extractCompletionText(payload) {
  const choice = Array.isArray(payload?.choices) ? payload.choices[0] : null;
  const finishReason = choice?.finish_reason || null;
  const msg = choice?.message;
  const promptFiltered = Array.isArray(payload?.prompt_filter_results) && payload.prompt_filter_results.some(
    p => Object.values(p?.content_filter_results || {}).some(r => r?.filtered || r?.detected)
  );
  const blockedToolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls.length : 0;

  if (msg) {
    if (typeof msg.content === 'string') {
      return { text: msg.content, finishReason, refusal: msg.refusal || null, promptFiltered, blockedToolCalls, shape: 'choices.message.string' };
    }
    if (Array.isArray(msg.content)) {
      const joined = msg.content
        .map(part => {
          if (typeof part === 'string') return part;
          if (typeof part?.text === 'string') return part.text;
          if (typeof part?.text?.value === 'string') return part.text.value;
          if (typeof part?.content === 'string') return part.content;
          return '';
        })
        .filter(Boolean)
        .join('\n');
      return { text: joined, finishReason, refusal: msg.refusal || null, promptFiltered, blockedToolCalls, shape: 'choices.message.array' };
    }
    if (typeof msg.refusal === 'string' && msg.refusal.trim()) {
      return { text: msg.refusal, finishReason, refusal: msg.refusal, promptFiltered, blockedToolCalls, shape: 'choices.message.refusal' };
    }
    if (msg.content === null || msg.content === undefined) {
      return { text: '', finishReason, refusal: msg.refusal || null, promptFiltered, blockedToolCalls, shape: `choices.message.${msg.content === null ? 'null' : 'undefined'}` };
    }
    return { text: '', finishReason, refusal: null, promptFiltered, blockedToolCalls, shape: `choices.message.${typeof msg.content}` };
  }

  if (typeof payload?.output_text === 'string') {
    return { text: payload.output_text, finishReason: 'stop', refusal: null, promptFiltered, blockedToolCalls: 0, shape: 'output_text' };
  }

  if (Array.isArray(payload?.output)) {
    const outputChunks = [];
    for (const item of payload.output) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (typeof part?.text === 'string') outputChunks.push(part.text);
        }
      }
    }
    if (outputChunks.length > 0) {
      return {
        text: outputChunks.join('\n'),
        finishReason: payload.status === 'incomplete' ? 'length' : 'stop',
        refusal: null,
        promptFiltered,
        blockedToolCalls: 0,
        shape: 'output.message.content'
      };
    }
  }

  const shape = Array.isArray(payload?.choices)
    ? `choices[${payload.choices.length}]`
    : payload && typeof payload === 'object'
      ? `keys:${Object.keys(payload).slice(0, 6).join(',')}`
      : typeof payload;

  return { text: '', finishReason, refusal: null, promptFiltered, blockedToolCalls, shape };
}

/**
 * Conservative token estimator (~4 chars per token)
 */
export function estimateTokens(text = '') {
  if (!text) return 0;
  return Math.ceil(String(text).length / 4);
}

export function estimateMessagesTokens(messages = []) {
  return messages.reduce((sum, m) => sum + 4 + estimateTokens(m?.content || ''), 0);
}

/**
 * Strips known sensitive secrets if an LLM output ever echoes environment patterns.
 */
export function redactSensitivePii(text = '') {
  return String(text || '')
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19 ? '[REDACTED_CARD]' : m;
    })
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_SSN]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
}

export function sanitizeAiOutput(text = '', env = process.env) {
  let cleaned = String(text || '');
  const secrets = [
    env.FOUNDRY_API_KEY,
    env.AZURE_OPENAI_API_KEY,
    env.AZURE_AI_SEARCH_API_KEY,
    env.JWT_SECRET,
    env.RAZORPAY_KEY_SECRET,
    env.RAZORPAY_WEBHOOK_SECRET,
    env.STRIPE_SECRET_KEY,
    env.STRIPE_WEBHOOK_SECRET,
    env.MONGODB_URI,
    env.SMTP_PASS,
    env.GMAIL_APP_PASSWORD,
    env.APPLICATIONINSIGHTS_CONNECTION_STRING
  ].filter(s => s && s.length >= 6);

  for (const s of secrets) {
    cleaned = cleaned.split(s).join('[REDACTED]');
  }
  if (env.AI_PII_PROTECTION_ENABLED !== 'false') {
    cleaned = redactSensitivePii(cleaned);
  }
  return cleaned.trim();
}

/**
 * Detects obvious prompt injection / secret exfiltration attempts targeting server internals.
 */
export function sanitizeUserPromptInput(input = '') {
  const str = String(input || '').trim();
  return str
    .replace(/<\/?(system|assistant|developer|tool_call)>/gi, '[tag]')
    .slice(0, 60000);
}

/**
 * Resolves the exact Azure AI Foundry request URL & headers based on endpoint shape and FOUNDRY_API_MODE.
 */
export function resolveFoundryRequest(config) {
  const { endpoint, modelDeployment, apiVersion, apiMode, apiKey } = config;
  const normalizedBase = normalizeAzureBaseEndpoint(endpoint);
  if (!config.endpointValid && normalizedBase) {
    try {
      const parsed = new URL(normalizedBase);
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))) {
        throw Object.assign(new Error('FOUNDRY_PROJECT_ENDPOINT must be a valid HTTPS URL.'), {
          status: 503,
          code: 'AI_NOT_CONFIGURED',
          expose: true
        });
      }
    } catch (err) {
      if (err.code === 'AI_NOT_CONFIGURED') throw err;
      throw Object.assign(new Error('FOUNDRY_PROJECT_ENDPOINT is not a valid URL.'), {
        status: 503,
        code: 'AI_NOT_CONFIGURED',
        expose: true
      });
    }
  }

  if (modelDeployment && !/^[a-zA-Z0-9._-]{1,120}$/.test(modelDeployment)) {
    throw Object.assign(new Error('Configured Azure AI Foundry deployment name is invalid.'), {
      status: 503,
      code: 'AI_DEPLOYMENT_INVALID',
      expose: true
    });
  }

  if (apiVersion && !/^\d{4}-\d{2}-\d{2}(?:-preview)?$/i.test(apiVersion)) {
    throw Object.assign(new Error('Configured Azure AI API version format is invalid.'), {
      status: 503,
      code: 'AI_NOT_CONFIGURED',
      expose: true
    });
  }

  const ALLOWED_MODES = new Set(['auto', 'azure-openai', 'azure-inference', 'openai-compatible', 'azure-responses']);
  const requestedMode = (apiMode || 'auto').toLowerCase();
  if (!ALLOWED_MODES.has(requestedMode)) {
    throw Object.assign(new Error('Configured FOUNDRY_API_MODE is invalid.'), {
      status: 503,
      code: 'AI_NOT_CONFIGURED',
      expose: true
    });
  }

  const cleanEndpoint = normalizedBase.replace(/\/+$/, '');
  const lower = cleanEndpoint.toLowerCase();

  let mode = requestedMode;
  if (mode === 'auto') {
    if (lower.includes('/openai/v1')) {
      mode = 'openai-compatible';
    } else if (lower.includes('.openai.azure.com') || (lower.includes('.cognitiveservices.azure.com') && !lower.includes('/models'))) {
      mode = 'azure-openai';
    } else {
      mode = 'azure-inference';
    }
  }

  let url;
  const headers = {
    'Content-Type': 'application/json',
    'api-key': apiKey
  };

  if (mode === 'azure-openai') {
    const azureRoot = cleanEndpoint.replace(/\/api\/projects\/[^/]+$/i, '');
    url = `${azureRoot}/openai/deployments/${encodeURIComponent(modelDeployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
  } else if (mode === 'azure-responses') {
    const azureRoot = cleanEndpoint.replace(/\/api\/projects\/[^/]+$/i, '');
    url = `${azureRoot}/openai/responses?api-version=${encodeURIComponent(apiVersion)}`;
  } else if (mode === 'openai-compatible') {
    url = cleanEndpoint.endsWith('/chat/completions')
      ? cleanEndpoint
      : `${cleanEndpoint}/chat/completions`;
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    // Strip Azure AI Foundry project path (/api/projects/<project>) because /models/chat/completions lives at resource root
    const inferenceRoot = cleanEndpoint.replace(/\/api\/projects\/[^/]+$/i, '');
    if (inferenceRoot.endsWith('/chat/completions')) {
      url = inferenceRoot;
    } else if (inferenceRoot.endsWith('/models')) {
      url = `${inferenceRoot}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
    } else {
      url = `${inferenceRoot}/models/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
    }
    headers.Authorization = `Bearer ${apiKey}`;
  }

  return { mode, url, headers };
}

export function clearModelCapabilityCache() {
  modelCapabilityCache.clear();
}

export function validateAndNormalizeAiMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw Object.assign(new Error('Conversation messages are required.'), {
      status: 400,
      code: 'INVALID_PROMPT',
      category: 'PAYLOAD_VALIDATION_ERROR',
      retryable: false,
      expose: true
    });
  }
  const normalized = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg || typeof msg !== 'object') {
      throw Object.assign(new Error(`Message at index ${i} must be an object with role and content.`), {
        status: 400,
        code: 'AZURE_INVALID_REQUEST',
        category: 'PAYLOAD_VALIDATION_ERROR',
        retryable: false,
        expose: true
      });
    }
    const role = String(msg.role || '').trim().toLowerCase();
    if (!ALLOWED_MESSAGE_ROLES.has(role)) {
      throw Object.assign(new Error(`Unsupported message role "${role || 'empty'}" at index ${i}.`), {
        status: 400,
        code: 'AZURE_INVALID_REQUEST',
        category: 'PAYLOAD_VALIDATION_ERROR',

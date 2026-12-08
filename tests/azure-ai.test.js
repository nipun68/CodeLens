import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AIService,
  resolveFoundryRequest,
  clearModelCapabilityCache,
  extractCompletionText,
  validateAndNormalizeAiMessages,
  buildSanitizedRequestPreview
} from '../server/services/aiService.js';
import { resolveEmbeddingEndpointUrl } from '../server/services/rag/rag.client.js';
import { TelemetryService, scrubTelemetryEnvelope } from '../server/services/telemetryService.js';
import { retrieveXyzKnowledge } from '../server/services/xyzKnowledgeService.js';
import { buildStructuredCodeContext } from '../server/services/aiAssistantService.js';

const validEnv = {
  AI_ENABLED: 'true',
  FOUNDRY_PROJECT_ENDPOINT: 'https://example-foundry.services.ai.azure.com',
  FOUNDRY_API_KEY: 'super-secret-foundry-key-123456',
  FOUNDRY_MODEL_DEPLOYMENT: 'gpt-4o-mini',
  AI_REQUEST_TIMEOUT_MS: '2000',
  AI_MAX_INPUT_TOKENS: '200',
  AI_MAX_OUTPUT_TOKENS: '150',
  AI_MAX_RETRIES: '0'
};

test('Azure AI: valid Foundry configuration formats request and strips echoed secrets', async () => {
  let capturedUrl = '';
  let capturedBody = null;
  let capturedHeaders = null;

  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Here is help. Key: super-secret-foundry-key-123456' } }],
      usage: { prompt_tokens: 20, completion_tokens: 12 }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const svc = new AIService({ fetchImpl: mockFetch, env: validEnv });
  const res = await svc.generateResponse({
    assistantType: 'mentor',
    messages: [{ role: 'user', content: 'Explain binary search complexity.' }],
    maxOutputTokens: 9999 // Should clamp to AI_MAX_OUTPUT_TOKENS (150)
  });

  assert.match(capturedUrl, /\/models\/chat\/completions/);
  assert.equal(capturedHeaders['api-key'], 'super-secret-foundry-key-123456');
  assert.equal(capturedBody.model, 'gpt-4o-mini');
  assert.equal(capturedBody.max_tokens, 150);
  assert.equal(res.content.includes('super-secret-foundry-key-123456'), false);
  assert.match(res.content, /\[REDACTED\]/);
  assert.equal(res.usage.inputTokens, 20);
  assert.equal(res.usage.outputTokens, 12);
});

test('Azure AI: supports Azure OpenAI & Cognitive Services deployment endpoint resolution', () => {
  const reqOpenAi = resolveFoundryRequest({
    endpoint: 'https://my-resource.openai.azure.com',
    modelDeployment: 'my-deploy',
    apiVersion: '2024-06-01',
    apiMode: 'auto',
    apiKey: 'secret'
  });
  assert.equal(reqOpenAi.mode, 'azure-openai');
  assert.equal(reqOpenAi.url, 'https://my-resource.openai.azure.com/openai/deployments/my-deploy/chat/completions?api-version=2024-06-01');

  const reqCog = resolveFoundryRequest({
    endpoint: 'https://codelens-ai-resource.cognitiveservices.azure.com/',
    modelDeployment: 'codelens-chat-model',
    apiVersion: '2024-05-01-preview',
    apiMode: 'auto',
    apiKey: 'secret'
  });
  assert.equal(reqCog.mode, 'azure-openai');
  assert.equal(reqCog.url, 'https://codelens-ai-resource.cognitiveservices.azure.com/openai/deployments/codelens-chat-model/chat/completions?api-version=2024-05-01-preview');
});

test('Azure AI: auto-adapts max_completion_tokens & temperature for GPT-5 / Cognitive Services deployments', async () => {
  clearModelCapabilityCache();
  const capturedBodies = [];
  let attempt = 0;

  const mockFetch = async (_url, init) => {
    attempt += 1;
    capturedBodies.push(JSON.parse(init.body));
    if (attempt === 1) {
      return new Response(JSON.stringify({
        error: {
          message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          code: 'unsupported_parameter',
          param: 'max_tokens'
        }
      }), { status: 400 });
    }
    if (attempt === 2) {
      return new Response(JSON.stringify({
        error: {
          message: "Unsupported value: 'temperature' does not support 0.3 with this model. Only the default (1) value is supported.",
          code: 'unsupported_value',
          param: 'temperature'
        }
      }), { status: 400 });
    }
    return new Response(JSON.stringify({
      model: 'gpt-5-mini-2025-08-07',
      choices: [{ finish_reason: 'stop', message: { content: 'Adapted reasoning reply.' } }],
      usage: {
        prompt_tokens: 18,
        completion_tokens: 120,
        completion_tokens_details: { reasoning_tokens: 96 }
      }
    }), { status: 200 });
  };

  const svc = new AIService({
    fetchImpl: mockFetch,
    env: {
      ...validEnv,
      FOUNDRY_PROJECT_ENDPOINT: 'https://codelens-ai-resource.cognitiveservices.azure.com/',
      FOUNDRY_MODEL_DEPLOYMENT: 'codelens-chat-model'
    }
  });

  const res = await svc.generateResponse({
    assistantType: 'mentor',
    tier: 'pro',
    messages: [{ role: 'user', content: 'Say OK' }]
  });

  assert.equal(attempt, 3);
  assert.equal('max_tokens' in capturedBodies[0], true);
  assert.equal('max_completion_tokens' in capturedBodies[1], true);
  assert.equal('temperature' in capturedBodies[2], false);
  assert.equal(res.apiMode, 'azure-openai');
  assert.equal(res.resolvedModel, 'gpt-5-mini-2025-08-07');
  assert.equal(res.usage.reasoningTokens, 96);
  assert.equal(res.content, 'Adapted reasoning reply.');
});

test('Azure AI: invalid credentials return 503 AI_AUTH_ERROR without leaking key', async () => {
  const events = [];
  const svc = new AIService({
    fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'PermissionDenied', message: 'Access denied' } }), { status: 401 }),
    env: validEnv,
    telemetry: {
      trackAiRequest: e => events.push(e),
      trackAiException: () => {}
    }
  });

  await assert.rejects(
    () => svc.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 503 && err.code === 'AI_AUTH_ERROR' && !err.message.includes('super-secret-foundry-key-123456')
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].errorCode, 'AI_AUTH_ERROR');
  assert.equal(events[0].status, 'error');
});

test('Azure AI: missing credentials or invalid deployment chars fail safely with 503', async () => {
  const svc = new AIService({ env: { AI_ENABLED: 'true' } });
  await assert.rejects(
    () => svc.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 503 && err.code === 'AI_NOT_CONFIGURED'
  );

  const badDeploySvc = new AIService({
    env: { ...validEnv, FOUNDRY_MODEL_DEPLOYMENT: 'bad/deployment?inject=1' }
  });
  await assert.rejects(
    () => badDeploySvc.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 503 && err.code === 'AI_DEPLOYMENT_INVALID'
  );
});

test('Azure AI: invalid deployment name returns 503 AI_DEPLOYMENT_INVALID', async () => {
  const mockFetch = async () => new Response(JSON.stringify({ error: { code: 'DeploymentNotFound' } }), { status: 404 });
  const svc = new AIService({ fetchImpl: mockFetch, env: validEnv });
  await assert.rejects(
    () => svc.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 503 && err.code === 'AI_DEPLOYMENT_INVALID'
  );
});

test('Azure AI: provider timeout returns 504 AI_TIMEOUT', async () => {
  const mockFetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });
  const svc = new AIService({
    fetchImpl: mockFetch,
    env: { ...validEnv, AI_REQUEST_TIMEOUT_MS: '50' }
  });
  await assert.rejects(
    () => svc.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 504 && err.code === 'AI_TIMEOUT'
  );
});

test('Azure AI: provider rate limit returns 429 AI_RATE_LIMITED', async () => {
  const mockFetch = async () => new Response(JSON.stringify({ error: { message: 'Too many requests' } }), { status: 429 });
  const svc = new AIService({ fetchImpl: mockFetch, env: validEnv });
  await assert.rejects(
    () => svc.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 429 && err.code === 'AI_RATE_LIMITED'
  );
});

test('Azure AI: malformed JSON, empty choices, or empty content returns 502 AI_MALFORMED_RESPONSE', async () => {
  const badJsonFetch = async () => new Response('not-json', { status: 200 });
  const svc1 = new AIService({ fetchImpl: badJsonFetch, env: validEnv });
  await assert.rejects(
    () => svc1.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 502 && err.code === 'AI_MALFORMED_RESPONSE'
  );

  const emptyChoicesFetch = async () => new Response(JSON.stringify({ choices: [] }), { status: 200 });
  const svc2 = new AIService({ fetchImpl: emptyChoicesFetch, env: validEnv });
  await assert.rejects(
    () => svc2.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 502 && err.code === 'AI_MALFORMED_RESPONSE'
  );

  const emptyContentFetch = async () => new Response(JSON.stringify({
    choices: [{ finish_reason: 'length', message: { content: '   ' } }]
  }), { status: 200 });
  const svc3 = new AIService({ fetchImpl: emptyContentFetch, env: validEnv });
  await assert.rejects(
    () => svc3.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 502 && err.code === 'AI_MALFORMED_RESPONSE'
  );
});

test('Azure AI: service unavailable / disabled returns 503', async () => {
  const svcDisabled = new AIService({ env: { ...validEnv, AI_ENABLED: 'false' } });
  await assert.rejects(
    () => svcDisabled.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 503 && err.code === 'AI_DISABLED'
  );

  const svc503 = new AIService({
    fetchImpl: async () => new Response('down', { status: 503 }),
    env: validEnv
  });
  await assert.rejects(
    () => svc503.generateResponse({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err.status === 503 && err.code === 'AI_UNAVAILABLE'
  );
});

test('Azure AI: enforces prompt input length limit', async () => {
  const svc = new AIService({ fetchImpl: async () => new Response('{}'), env: validEnv });
  const hugePrompt = 'a'.repeat(2000); // > 200 tokens
  await assert.rejects(
    () => svc.generateResponse({ messages: [{ role: 'user', content: hugePrompt }] }),
    err => err.status === 400 && err.code === 'AI_INPUT_TOO_LARGE'
  );
});

test('XYZ knowledge retrieval & AI Mentor static vs executed context separation', () => {
  const docs = retrieveXyzKnowledge('How do Razorpay invoices and PDFs work?', 2);
  assert.ok(docs.some(d => d.id === 'billing-razorpay-invoices'));


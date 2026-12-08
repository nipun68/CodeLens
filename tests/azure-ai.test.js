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

test('Azure Responses: structured output and token accounting survive the API-mode translation', async () => {
  let body;
  const svc = new AIService({
    env: { ...validEnv, FOUNDRY_PROJECT_ENDPOINT: 'https://example.openai.azure.com', FOUNDRY_API_MODE: 'azure-responses' },
    fetchImpl: async (_url, init) => {
      body = JSON.parse(init.body);
      return Response.json({ output_text: '{"question":"How does it work?"}', usage: { input_tokens: 23, output_tokens: 12 } });
    }
  });
  const schema = { type: 'object', properties: { question: { type: 'string' } }, required: ['question'], additionalProperties: false };
  const result = await svc.generateResponse({
    assistantType: 'interviewer',
    messages: [{ role: 'user', content: 'Ask a question.' }],
    responseFormat: { type: 'json_schema', json_schema: { name: 'question', strict: true, schema } }
  });
  assert.deepEqual(body.text.format, { type: 'json_schema', name: 'question', strict: true, schema });
  assert.equal(result.usage.inputTokens, 23);
  assert.equal(result.usage.outputTokens, 12);
});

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

  const staticCtx = buildStructuredCodeContext({
    code: 'print(1)',
    language: 'python',
    executionContext: { executed: false }
  });
  assert.match(staticCtx, /FALSE \(static inspection only/);

  const execCtx = buildStructuredCodeContext({
    code: 'print(1)',
    language: 'python',
    executionContext: { executed: true, stdout: '1\n', exitCode: 0 }
  });
  assert.match(execCtx, /TRUE \(actual execution data attached\)/);
  assert.match(execCtx, /Actual Runtime Output \(stdout\): 1/);
});

test('Application Insights telemetry initializes safely, tracks metrics/events, and scrubs secrets/prompts', async () => {
  const recorded = { events: [], dependencies: [], metrics: [], exceptions: [], processors: [], started: false };
  const fakeEnv = {
    APPLICATIONINSIGHTS_ENABLED: 'true',
    APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://eastus.in.applicationinsights.azure.com/',
    APPINSIGHTS_ROLE_NAME: 'codelens-api-test',
    FOUNDRY_API_KEY: 'super-secret-foundry-key-123456'
  };

  const mockDefaultClient = {
    context: { tags: {}, keys: { cloudRole: 'ai.cloud.role' } },
    addTelemetryProcessor: fn => recorded.processors.push(fn),
    trackEvent: e => recorded.events.push(e),
    trackDependency: d => recorded.dependencies.push(d),
    trackMetric: m => recorded.metrics.push(m),
    trackException: x => recorded.exceptions.push(x)
  };

  const chain = {
    setAutoCollectRequests: () => chain,
    setAutoCollectPerformance: () => chain,
    setAutoCollectExceptions: () => chain,
    setAutoCollectDependencies: () => chain,
    setAutoCollectConsole: () => chain,
    setSendLiveMetrics: () => chain,
    setUseDiskRetryCaching: () => chain
  };

  const mockSdk = {
    setup: () => chain,
    start: () => { recorded.started = true; },
    defaultClient: mockDefaultClient
  };

  const telemetry = new TelemetryService({ env: fakeEnv });
  const status = await telemetry.init(async () => mockSdk);

  assert.equal(status.active, true);
  assert.equal(status.reason, 'connected');
  assert.equal(recorded.started, true);
  assert.equal(mockDefaultClient.context.tags['ai.cloud.role'], 'codelens-api-test');
  assert.equal(recorded.processors.length, 1);

  const aiSvc = new AIService({
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'Telemetry verified.' } }],
      usage: { prompt_tokens: 14, completion_tokens: 8 }
    }), { status: 200 }),
    env: { ...validEnv, ...fakeEnv },
    telemetry
  });

  await aiSvc.generateResponse({
    assistantType: 'xyz',
    tier: 'pro',
    messages: [{ role: 'user', content: 'PRIVATE_PROMPT_DO_NOT_LOG' }]
  });

  assert.equal(recorded.events.length, 1);
  assert.equal(recorded.events[0].name, 'CodeLens.AI.Request');
  assert.equal(recorded.events[0].properties.assistantType, 'xyz');
  assert.equal(recorded.events[0].properties.tier, 'pro');
  assert.equal(recorded.dependencies.length, 1);
  assert.equal(recorded.dependencies[0].target, 'example-foundry.services.ai.azure.com');
  assert.equal(recorded.metrics.length, 3);
  assert.equal(JSON.stringify(recorded.events).includes('PRIVATE_PROMPT_DO_NOT_LOG'), false);
  assert.equal(JSON.stringify(recorded.events).includes('super-secret-foundry-key-123456'), false);

  const envelope = {
    data: {
      baseData: {
        data: 'api-key=super-secret-foundry-key-123456',
        properties: {
          prompt: 'secret user prompt',
          code: 'console.log(1)',
          assistantType: 'mentor',
          leakedKey: 'super-secret-foundry-key-123456'
        }
      }
    }
  };
  scrubTelemetryEnvelope(envelope, fakeEnv);
  assert.equal('prompt' in envelope.data.baseData.properties, false);
  assert.equal('code' in envelope.data.baseData.properties, false);
  assert.equal(envelope.data.baseData.properties.leakedKey, '[REDACTED]');
  assert.equal(envelope.data.baseData.data.includes('super-secret-foundry-key-123456'), false);
});

test('Azure AI: recovers from reasoning length exhaustion, parses part arrays, and logs safe diagnostics', async () => {
  clearModelCapabilityCache();
  const capturedBodies = [];
  const diagWarnings = [];
  let call = 0;

  const mockFetch = async (_url, init) => {
    call += 1;
    capturedBodies.push(JSON.parse(init.body));
    if (call === 1) {
      return new Response(JSON.stringify({
        model: 'gpt-5-mini-2025-08-07',
        choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }],
        usage: { prompt_tokens: 100, completion_tokens: 150, completion_tokens_details: { reasoning_tokens: 150 } }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      model: 'gpt-5-mini-2025-08-07',
      choices: [{
        finish_reason: 'stop',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Recovered CodeLens explanation.' }] }
      }],
      usage: { prompt_tokens: 100, completion_tokens: 210, completion_tokens_details: { reasoning_tokens: 64 } }
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const svc = new AIService({
    fetchImpl: mockFetch,
    env: {
      ...validEnv,
      NODE_ENV: 'development',
      FOUNDRY_PROJECT_ENDPOINT: 'https://codelens-ai-resource.cognitiveservices.azure.com/',
      FOUNDRY_MODEL_DEPLOYMENT: 'codelens-chat-model',
      FOUNDRY_TOKEN_PARAM: 'max_completion_tokens',
      FOUNDRY_TEMPERATURE_MODE: 'omit'
    },
    logger: {
      info: () => {},
      warn: msg => diagWarnings.push(String(msg))
    }
  });

  const res = await svc.generateResponse({
    assistantType: 'xyz',
    messages: [{ role: 'user', content: 'SECRET_USER_PROMPT Explain CodeLens.' }]
  });

  assert.equal(call, 2);
  assert.equal(capturedBodies[0].max_completion_tokens, 150);
  assert.equal(capturedBodies[1].max_completion_tokens, 2400);
  assert.equal(capturedBodies[1].reasoning_effort, 'low');
  assert.equal(res.content, 'Recovered CodeLens explanation.');
  assert.equal(res.usage.outputTokens, 210);
  assert.equal(diagWarnings.length, 1);
  assert.match(diagWarnings[0], /"finishReason":"length"/);
  assert.equal(diagWarnings[0].includes('super-secret-foundry-key-123456'), false);
  assert.equal(diagWarnings[0].includes('SECRET_USER_PROMPT'), false);

  const partExtracted = extractCompletionText({
    choices: [{ finish_reason: 'stop', message: { content: [{ type: 'output_text', text: { value: 'Hello' } }] } }]
  });
  assert.equal(partExtracted.text, 'Hello');
});

test('Azure AI: normalizes Foundry /api/projects & /openai/responses endpoints, validates preflight payloads, and adapts top_p', async () => {
  clearModelCapabilityCache();

  // 1. Foundry project URL strips /api/projects/<project> for models inference
  const foundryProjectReq = resolveFoundryRequest({
    endpoint: 'https://codelens-ai-resource.services.ai.azure.com/api/projects/codelens-ai',
    modelDeployment: 'codelens-chat-model',
    apiVersion: '2024-05-01-preview',
    apiMode: 'auto',
    apiKey: 'secret-k'
  });
  assert.equal(foundryProjectReq.mode, 'azure-inference');
  assert.equal(foundryProjectReq.url, 'https://codelens-ai-resource.services.ai.azure.com/models/chat/completions?api-version=2024-05-01-preview');

  // 2. Azure OpenAI URL ending in /openai/responses normalizes cleanly for both Chat Completions and RAG Embeddings
  const aoaiStripped = resolveFoundryRequest({
    endpoint: 'https://codelens-ai-resource.cognitiveservices.azure.com/openai/responses',
    modelDeployment: 'codelens-chat-model',
    apiVersion: '2024-05-01-preview',
    apiMode: 'auto',
    apiKey: 'secret-k'
  });
  assert.equal(aoaiStripped.mode, 'azure-openai');
  assert.equal(aoaiStripped.url, 'https://codelens-ai-resource.cognitiveservices.azure.com/openai/deployments/codelens-chat-model/chat/completions?api-version=2024-05-01-preview');

  const embUrl = resolveEmbeddingEndpointUrl({
    openaiEndpoint: 'https://codelens-ai-resource.cognitiveservices.azure.com/openai/responses?api-version=2025-04-01-preview',
    embeddingDeployment: 'text-embedding-3-small',
    openaiApiVersion: '2024-05-01-preview'
  });
  assert.equal(embUrl, 'https://codelens-ai-resource.cognitiveservices.azure.com/openai/deployments/text-embedding-3-small/embeddings?api-version=2024-05-01-preview');

  // 3. Preflight validation rejects malformed roles, empty content, invalid tools without hitting fetch
  let fetchCalled = false;
  const guardSvc = new AIService({
    fetchImpl: async () => { fetchCalled = true; return new Response('{}'); },
    env: validEnv
  });
  assert.throws(() => validateAndNormalizeAiMessages([{ role: 'hacker', content: 'hi' }]), err => err.status === 400 && err.code === 'AZURE_INVALID_REQUEST');
  await assert.rejects(
    () => guardSvc.generateResponse({
      messages: [{ role: 'user', content: 'Hi' }],
      responseFormat: { type: 'invalid_mode' }
    }),
    err => err.status === 400 && err.code === 'AZURE_INVALID_REQUEST'
  );
  await assert.rejects(
    () => guardSvc.generateResponse({
      messages: [{ role: 'user', content: 'Hi' }],
      toolChoice: 'auto'
    }),
    err => err.status === 400 && err.code === 'AZURE_INVALID_REQUEST'
  );
  assert.equal(fetchCalled, false);

  // 4. Auto-adapts unsupported top_p parameter and caches capability
  let calls = 0;
  const bodies = [];
  const topPSvc = new AIService({
    fetchImpl: async (_u, init) => {
      calls += 1;
      bodies.push(JSON.parse(init.body));
      if (calls === 1) {
        return new Response(JSON.stringify({
          error: { code: 'unsupported_parameter', param: 'top_p', message: "Unsupported parameter: 'top_p' is not supported with this model." }
        }), { status: 400 });
      }
      return new Response(JSON.stringify({
        model: 'gpt-5-mini-2025-08-07',
        choices: [{ finish_reason: 'stop', message: { content: 'Top-p adapted!' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 }
      }), { status: 200 });
    },
    env: {
      ...validEnv,
      FOUNDRY_PROJECT_ENDPOINT: 'https://codelens-ai-resource.cognitiveservices.azure.com/',
      FOUNDRY_MODEL_DEPLOYMENT: 'custom-topp-deploy',
      FOUNDRY_TOKEN_PARAM: 'max_completion_tokens',
      FOUNDRY_TEMPERATURE_MODE: 'always',
      FOUNDRY_TOP_P_MODE: 'always',
      AI_TOP_P: '0.95'
    }
  });

  const adaptedRes = await topPSvc.generateResponse({ messages: [{ role: 'user', content: 'Test top_p' }] });
  assert.equal(calls, 2);
  assert.equal(bodies[0].top_p, 0.95);
  assert.equal('top_p' in bodies[1], false);
  assert.equal(adaptedRes.content, 'Top-p adapted!');

  // 5. Sanitized request preview strips secrets cleanly
  const preview = buildSanitizedRequestPreview({
    url: foundryProjectReq.url,
    mode: foundryProjectReq.mode,
    modelDeployment: 'codelens-chat-model',
    apiVersion: '2024-05-01-preview',
    payload: { messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], max_completion_tokens: 120 }
  });
  assert.deepEqual(preview.messageRoles, ['system', 'user']);
  assert.deepEqual(preview.tokenParam, { max_completion_tokens: 120 });
});

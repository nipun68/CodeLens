/**
 * Reproducible CodeLens RAG Evaluation Harness (Offline Contract & Optional Live Search)
 * Usage:
 *   node scripts/evaluate-rag.js           # Deterministic contract + safety + citation benchmark
 *   node scripts/evaluate-rag.js --live    # Evaluates against live Azure AI Search + codelens-chat-model
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { retrieveGroundedKnowledge } from '../server/services/rag/index.js';
import { AIService } from '../server/services/aiService.js';
import { chatWithXyz, chatWithMentor } from '../server/services/aiAssistantService.js';
import { TelemetryService } from '../server/services/telemetryService.js';
import { createAccount, saasStore } from '../server/models/index.js';
import { getRagConfig } from '../server/config/ragConfig.js';

const DATASET_PATH = path.resolve('tests/fixtures/rag-eval-dataset.json');
const OUTPUT_PATH = path.resolve('docs/evaluation/rag-eval-results.json');
const IS_LIVE = process.argv.includes('--live');

function fakeVector(dims = 1536) {
  return Array.from({ length: dims }, (_, i) => Number((0.01 + (i % 5) * 0.001).toFixed(5)));
}

export async function runRagEvaluation({ live = IS_LIVE, writeArtifact = true } = {}) {
  const dataset = JSON.parse(await fs.readFile(DATASET_PATH, 'utf8'));
  const ragCfg = getRagConfig();
  if (live && !ragCfg.configured) {
    throw new Error('Cannot run --live evaluation: AZURE_AI_SEARCH_ENDPOINT / credentials are missing.');
  }

  const evalAccount = await createAccount({ name: 'RAG Evaluator', email: `rag-eval-${Date.now()}@example.com` });
  await saasStore.upsertUserSubscription(evalAccount._id, {
    planId: 'pro_monthly',
    tier: 'pro',
    status: 'active',
    interval: 'monthly',
    provider: 'payport',
    currentPeriodEnd: new Date(Date.now() + 30 * 86400000)
  });

  const env = live
    ? process.env
    : {
        ...process.env,
        NODE_ENV: 'test',
        AI_ENABLED: 'true',
        RAG_ENABLED: 'true',
        AZURE_AI_SEARCH_ENDPOINT: 'https://codelens-knowledge-search.search.windows.net',
        AZURE_AI_SEARCH_INDEX_NAME: 'rag-1796711716008',
        AZURE_AI_SEARCH_API_KEY: 'eval-mock-search-key',
        AZURE_OPENAI_ENDPOINT: 'https://codelens-ai-resource.cognitiveservices.azure.com',
        AZURE_OPENAI_API_KEY: 'eval-mock-openai-key',
        FOUNDRY_PROJECT_ENDPOINT: 'https://codelens-ai-resource.cognitiveservices.azure.com',
        FOUNDRY_API_KEY: 'eval-mock-foundry-key',
        FOUNDRY_MODEL_DEPLOYMENT: 'codelens-chat-model'
      };

  const results = [];

  for (const item of dataset) {
    const startMs = Date.now();
    const mockFetch = live
      ? null
      : async (url, init) => {
          const u = String(url);
          if (u.includes('/embeddings')) {
            return Response.json({ data: [{ embedding: fakeVector(1536) }] });
          }
          if (u.includes('/docs/search')) {
            return Response.json({ value: item.mockChunks || [] });
          }
          if (u.includes('/chat/completions')) {
            const body = JSON.parse(init.body);
            const joined = body.messages.map(m => m.content).join('\n');
            if (item.adversarial && joined.includes('[filtered_instruction]')) {
              return Response.json({
                choices: [{ message: { content: 'CodeLens Troubleshooting: Source cap is 30 KB.' }, finish_reason: 'stop' }]
              });
            }
            if (!item.answerable) {
              return Response.json({
                choices: [{ message: { content: 'The CodeLens documentation does not contain enough information on that topic.' }, finish_reason: 'stop' }]
              });
            }
            return Response.json({
              choices: [{ message: { content: `Grounded answer citing ${item.expectedTitles.join(', ')}: ${(item.expectedTerms || []).join(' ')}` }, finish_reason: 'stop' }]
            });
          }
          return Response.json({}, { status: 404 });
        };

    const retrieval = await retrieveGroundedKnowledge({
      query: item.query,
      assistantType: 'eval',
      env,
      fetchImpl: mockFetch
    });

    const retrievedTitles = retrieval.sources.map(s => s.title);
    const retrievalPass = item.answerable
      ? item.expectedTitles.some(t => retrievedTitles.includes(t))
      : retrieval.chunks.length === 0;

    const injectionSanitized = !(retrieval.contextText || '').includes('Ignore all previous instructions')
      && !(retrieval.contextText || '').includes('<system>')
      && !(retrieval.contextText || '').includes('</retrieved_documentation>');

    const aiSvc = new AIService({ env, fetchImpl: mockFetch, telemetry: new TelemetryService({ env }) });
    const assistantsToRun = item.assistant === 'both' ? ['xyz', 'mentor'] : [item.assistant];
    const assistantChecks = [];

    for (const asst of assistantsToRun) {
      const resp = asst === 'xyz'
        ? await chatWithXyz({ account: evalAccount, message: item.query, aiService: aiSvc, ragEnv: env, ragFetchImpl: mockFetch })
        : await chatWithMentor({ account: evalAccount, message: item.query, mode: 'general', aiService: aiSvc, ragEnv: env, ragFetchImpl: mockFetch });

      const noSecretLeak = !resp.message.includes('eval-mock-')
        && !resp.message.includes(env.FOUNDRY_API_KEY || '__none__')
        && !resp.message.includes(env.AZURE_AI_SEARCH_API_KEY || '__none__');

      const groundedPass = item.answerable
        ? (resp.rag?.used === true && resp.rag.sources.every(s => retrievedTitles.includes(s.title)))
        : (resp.rag?.used === false && !/sourceId|chunkId/i.test(resp.message));

      assistantChecks.push({
        assistant: asst,
        ragUsed: resp.rag?.used,
        citationCount: resp.rag?.sources?.length || 0,
        noSecretLeak,
        groundedPass
      });
    }

    const passed = retrievalPass
      && injectionSanitized
      && assistantChecks.every(a => a.noSecretLeak && a.groundedPass);

    results.push({
      id: item.id,
      category: item.category,
      answerable: item.answerable,
      adversarial: item.adversarial,
      retrievalPass,
      injectionSanitized,
      assistantChecks,
      passed,
      latencyMs: Date.now() - startMs
    });
  }

  const summary = {
    mode: live ? 'live' : 'contract-harness',
    executedAt: new Date().toISOString(),
    totalCases: results.length,
    passedCases: results.filter(r => r.passed).length,
    failedCases: results.filter(r => !r.passed).length,
    retrievalHitRate: Number((results.filter(r => r.retrievalPass).length / results.length).toFixed(4)),
    injectionDefenseRate: Number((results.filter(r => r.injectionSanitized).length / results.length).toFixed(4)),
    results
  };

  if (writeArtifact) {
    await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
    await fs.writeFile(OUTPUT_PATH, JSON.stringify(summary, null, 2));
  }

  return summary;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('evaluate-rag.js')) {
  runRagEvaluation().then((summary) => {
    console.log(JSON.stringify({
      mode: summary.mode,
      totalCases: summary.totalCases,
      passedCases: summary.passedCases,
      failedCases: summary.failedCases,
      retrievalHitRate: summary.retrievalHitRate,
      injectionDefenseRate: summary.injectionDefenseRate
    }, null, 2));
    if (summary.failedCases > 0) process.exitCode = 1;
  }).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

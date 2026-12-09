import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connectStore, createAccount, mutateAccount, saasStore } from '../server/models/index.js';
import { AIService } from '../server/services/aiService.js';
import { chatWithMentor, chatWithXyz, getUserConversation } from '../server/services/aiAssistantService.js';
import {
  getAiQuotaStatus,
  getQuotaPeriodWindow,
  buildEntitlementSummary
} from '../server/services/entitlementService.js';
import {
  getSharedAiQuotaStatus,
  reserveSharedAiQuotaSlot,
  finalizeSharedAiQuotaSlot
} from '../server/services/aiQuotaService.js';
import { getOrInitCareerGoal, submitSkillAssessment } from '../server/services/careerGoalService.js';

test('Shared AI Quotas, Switching XYZ/Mentor, Concurrency, Provider Failure, Period Expiry & Pro/Pro Max', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-ai-quota-'));
  const prevEnv = { ...process.env };
  process.env.MONGODB_URI = '';
  process.env.DATA_FILE = path.join(dir, 'state.json');
  process.env.AI_ENABLED = 'true';
  process.env.FOUNDRY_PROJECT_ENDPOINT = 'https://mock-foundry.services.ai.azure.com';
  process.env.FOUNDRY_API_KEY = 'mock-key-for-quota-tests';
  process.env.FOUNDRY_MODEL_DEPLOYMENT = 'gpt-4o-mini';
  process.env.AI_FREE_QUOTA = '2';
  process.env.AI_FREE_PERIOD = 'monthly';
  process.env.AI_PRO_QUOTA = '50';
  process.env.AI_PRO_PERIOD = 'monthly';
  process.env.AI_PRO_MAX_QUOTA = '1000';
  process.env.AI_PRO_MAX_PERIOD = 'monthly';

  t.after(async () => {
    Object.assign(process.env, prevEnv);
    await rm(dir, { recursive: true, force: true });
  });

  await connectStore();

  const okAi = new AIService({
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'Static explanation: O(n) loop.' } }],
      usage: { prompt_tokens: 15, completion_tokens: 10 }
    }), { status: 200 }),
    env: process.env
  });

  const failingAi = new AIService({
    fetchImpl: async () => new Response('down', { status: 503 }),
    env: { ...process.env, AI_MAX_RETRIES: '0' }
  });

  const freeUser = await createAccount({ email: 'free-ai@example.com' });
  const switchUser = await createAccount({ email: 'switch-ai@example.com' });
  const otherUser = await createAccount({ email: 'other-ai@example.com' });

  // 0. Free user starts with 2 remaining shared interactions across XYZ and AI Mentor
  const initialSummary = await buildEntitlementSummary(freeUser._id);
  assert.equal(initialSummary.aiQuota.shared.limit, 2);
  assert.equal(initialSummary.aiQuota.shared.remaining, 2);
  assert.equal(initialSummary.aiQuota.xyz.limit, 2);
  assert.equal(initialSummary.aiQuota.xyz.remaining, 2);
  assert.equal(initialSummary.aiQuota.mentor.limit, 2);
  assert.equal(initialSummary.aiQuota.mentor.remaining, 2);

  // 1. Failed provider request does NOT consume shared quota
  await assert.rejects(
    () => chatWithMentor({ account: freeUser, message: 'Explain loops', aiService: failingAi }),
    err => err.status === 503
  );
  const qAfterFail = await getSharedAiQuotaStatus(freeUser._id);
  assert.equal(qAfterFail.remaining, 2);
  assert.equal(qAfterFail.used, 0);

  // 2. Switching between XYZ (1/2) -> AI Mentor (2/2) -> 3rd call rejected (0 remaining)
  const step1Xyz = await chatWithXyz({ account: switchUser, message: 'How does CodeLens work?', aiService: okAi });
  assert.equal(step1Xyz.success, true);
  assert.equal(step1Xyz.quota.shared, true);
  assert.equal(step1Xyz.quota.limit, 2);
  assert.equal(step1Xyz.quota.used, 1);
  assert.equal(step1Xyz.quota.remaining, 1);

  const mentorAfterXyz = await getAiQuotaStatus(switchUser._id, 'mentor');
  assert.equal(mentorAfterXyz.remaining, 1);

  const step2Mentor = await chatWithMentor({ account: switchUser, message: 'Explain loops', aiService: okAi });
  assert.equal(step2Mentor.quota.used, 2);
  assert.equal(step2Mentor.quota.remaining, 0);
  assert.equal(step2Mentor.quota.exhausted, true);

  await assert.rejects(
    () => chatWithXyz({ account: switchUser, message: 'Another XYZ question', aiService: okAi }),
    err => err.status === 429 && err.code === 'AI_QUOTA_EXHAUSTED' && /shared AI interactions/.test(err.message)
  );
  await assert.rejects(
    () => chatWithMentor({ account: switchUser, message: 'Another Mentor question', aiService: okAi }),
    err => err.status === 429 && err.code === 'AI_QUOTA_EXHAUSTED'
  );

  // 3. Idempotent client retry does not double-charge quota
  const idempUser = await createAccount({ email: 'idemp@example.com' });
  const r1 = await chatWithXyz({ account: idempUser, message: 'Explain Razorpay billing', clientRequestId: 'req-abc-1', aiService: okAi });
  const r2 = await chatWithXyz({ account: idempUser, message: 'Explain Razorpay billing', clientRequestId: 'req-abc-1', aiService: okAi });
  assert.equal(r1.quota.used, 1);
  assert.equal(r2.quota.used, 1);
  assert.equal(r2.message, r1.message);

  // 4. Concurrent burst across XYZ and Mentor cannot bypass Free 2-message shared limit
  const concurrent = await Promise.allSettled([
    chatWithXyz({ account: freeUser, message: 'XYZ Q1', aiService: okAi }),
    chatWithMentor({ account: freeUser, message: 'Mentor Q2', aiService: okAi }),
    chatWithXyz({ account: freeUser, message: 'XYZ Q3', aiService: okAi }),
    chatWithMentor({ account: freeUser, message: 'Mentor Q4', aiService: okAi })
  ]);
  const fulfilled = concurrent.filter(r => r.status === 'fulfilled');
  const rejected = concurrent.filter(r => r.status === 'rejected');
  assert.equal(fulfilled.length, 2);
  assert.equal(rejected.length, 2);
  assert.ok(rejected.every(r => r.reason.status === 429 && r.reason.code === 'AI_QUOTA_EXHAUSTED'));

  // 5. Free user at zero shared interactions gets clear 429 upgrade message
  await assert.rejects(
    () => chatWithMentor({ account: freeUser, message: 'Q5', aiService: okAi }),
    err => err.status === 429 && /Upgrade to CodeLens Pro/.test(err.message)
  );

  // 6. Free user cannot bypass frontend to access Pro-only interview_prep mode
  await assert.rejects(
    () => chatWithMentor({ account: switchUser, message: 'Mock interview', mode: 'interview_prep', aiService: okAi }),
    err => err.status === 403 && err.code === 'PRO_FEATURE_REQUIRED'
  );

  // 7. Conversation ownership isolation & bad conversation ID validation before quota reservation
  const mentorConv = fulfilled.find(r => r.value.conversation.assistantType === 'mentor');
  const convId = mentorConv ? mentorConv.value.conversation.conversationId : step2Mentor.conversation.conversationId;
  await assert.rejects(
    () => getUserConversation(convId, otherUser._id),
    err => err.status === 404
  );
  await assert.rejects(
    () => chatWithMentor({ account: otherUser, conversationId: convId, message: 'Hijack', aiService: okAi }),
    err => err.status === 404
  );
  await assert.rejects(
    () => chatWithXyz({ account: freeUser, message: '   ', aiService: okAi }),
    err => err.status === 400 && err.code === 'INVALID_PROMPT'
  );
  await assert.rejects(
    () => chatWithMentor({ account: freeUser, conversationId: 'invalid id!', message: 'Hi', aiService: okAi }),
    err => err.status === 400 && err.code === 'INVALID_CONVERSATION_ID'
  );
  await assert.rejects(
    () => chatWithMentor({ account: freeUser, code: 'x'.repeat(35000), message: 'Review', aiService: okAi }),
    err => err.status === 400 && err.code === 'AI_INPUT_TOO_LARGE'
  );

  // 8. Expired quota period automatically resets allowance in new window
  const expiryUser = await createAccount({ email: 'expiry@example.com' });
  const novSlot1 = await reserveSharedAiQuotaSlot(expiryUser._id, 'xyz', { now: new Date('2026-11-30T23:50:00Z') });
  await finalizeSharedAiQuotaSlot(novSlot1, { success: true });
  const novSlot2 = await reserveSharedAiQuotaSlot(expiryUser._id, 'mentor', { now: new Date('2026-11-30T23:55:00Z') });
  await finalizeSharedAiQuotaSlot(novSlot2, { success: true });
  await assert.rejects(
    () => reserveSharedAiQuotaSlot(expiryUser._id, 'xyz', { now: new Date('2026-11-30T23:59:00Z') }),
    err => err.status === 429 && err.code === 'AI_QUOTA_EXHAUSTED'
  );
  const decStatus = await getSharedAiQuotaStatus(expiryUser._id, 'shared', { now: new Date('2026-12-01T00:05:00Z') });
  assert.equal(decStatus.periodKey, '2026-12');
  assert.equal(decStatus.used, 0);
  assert.equal(decStatus.remaining, 2);

  // 9. Pro user entitlement unlocks higher shared quota (50) and interview_prep mode
  await saasStore.upsertUserSubscription(freeUser._id, {
    planId: 'pro_monthly',
    tier: 'pro',
    status: 'active',
    interval: 'monthly',
    provider: 'razorpay',
    currentPeriodEnd: new Date(Date.now() + 86400000)
  });
  await mutateAccount(freeUser._id, a => {
    a.state.subscription = { plan: 'pro', status: 'active', interval: 'monthly', demo: false };
  });

  const proSummary = await buildEntitlementSummary(freeUser._id);
  assert.equal(proSummary.plan, 'pro');
  assert.equal(proSummary.aiQuota.shared.limit, 50);
  assert.equal(proSummary.aiQuota.shared.remaining, 48);
  assert.equal(proSummary.aiQuota.xyz.remaining, 48);
  assert.equal(proSummary.aiQuota.mentor.remaining, 48);

  const proRes = await chatWithMentor({
    account: freeUser,
    message: 'Give me a backend system interview question',
    mode: 'interview_prep',
    aiService: okAi
  });
  assert.equal(proRes.reply.mode, 'interview_prep');
  assert.equal(proRes.quota.remaining, 47);

  // 10. Pro Max user has separate 1000-message quota tier configuration
  const proMaxUser = await createAccount({ email: 'promax@example.com' });
  await saasStore.upsertUserSubscription(proMaxUser._id, {
    planId: 'pro_max',
    tier: 'pro_max',
    status: 'active',
    interval: 'monthly',
    provider: 'razorpay',
    currentPeriodEnd: new Date(Date.now() + 86400000)
  });
  const proMaxSummary = await buildEntitlementSummary(proMaxUser._id);
  assert.equal(proMaxSummary.plan, 'pro_max');
  assert.equal(proMaxSummary.aiQuota.shared.limit, 1000);
  assert.equal(proMaxSummary.aiQuota.shared.remaining, 1000);
  const proMaxXyz = await chatWithXyz({ account: proMaxUser, message: 'Pro Max question', aiService: okAi });
  assert.equal(proMaxXyz.quota.limit, 1000);
  assert.equal(proMaxXyz.quota.remaining, 999);

  // 11. Quota period window reset keys (daily, monthly, lifetime)
  const d1 = getQuotaPeriodWindow('daily', new Date('2026-11-30T10:00:00Z'));
  const d2 = getQuotaPeriodWindow('daily', new Date('2026-12-01T00:01:00Z'));
  assert.notEqual(d1.periodKey, d2.periodKey);
  assert.equal(getQuotaPeriodWindow('lifetime').periodKey, 'lifetime');
  assert.equal(getQuotaPeriodWindow('lifetime').resetAt, null);

  // 12. Career Goal Mode assessment & weak topics + level adaptation
  const { updateCareerGoalSelection } = await import('../server/services/careerGoalService.js');
  const beginnerGoal = await getOrInitCareerGoal(freeUser);
  assert.equal(beginnerGoal.experienceLevel, 'beginner');
  assert.match(beginnerGoal.roleSummary, /Beginner track/i);

  const advGoal = await updateCareerGoalSelection(freeUser, {
    targetRole: 'backend-developer',
    experienceLevel: 'advanced'
  });
  assert.equal(advGoal.experienceLevel, 'advanced');
  assert.equal(advGoal.levelLabel, 'Advanced');
  assert.match(advGoal.roleSummary, /Advanced track/i);
  assert.ok(advGoal.roadmapModules.some(m => m.recommendedDifficulty === 'hard'));
  assert.notEqual(advGoal.weeklyObjectives[0].title, beginnerGoal.weeklyObjectives[0].title);
  assert.match(advGoal.projectRecommendations[0].stack, /Scale & Benchmarks/i);

  const assessed = await submitSkillAssessment(freeUser, {
    scores: { 'Arrays & Strings': 85, 'Trees & Graphs': 35 }
  });
  assert.deepEqual(assessed.weakTopics, ['Trees & Graphs']);
  assert.match(assessed.disclaimer, /does not guarantee job placement/i);
});

test('AI HTTP routes enforce authentication, input validation, health diagnostics, and safe error exposure', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-ai-http-'));
  const srvPort = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });

  let server;
  const env = {
    ...process.env,
    PORT: String(srvPort),
    NODE_ENV: 'test',
    MONGODB_URI: '',
    DATA_FILE: path.join(dir, 'state.json'),
    JWT_SECRET: 'test-ai-http-secret-32-chars-minimum-1234',
    APP_URL: `http://localhost:${srvPort}`,
    DEMO_BILLING: 'true',
    RAZORPAY_ENABLED: 'false',
    RAZORPAY_KEY_ID: '',
    RAZORPAY_KEY_SECRET: '',
    STRIPE_SECRET_KEY: '',
    JUDGE0_URL: '',
    FOUNDRY_PROJECT_ENDPOINT: '',
    FOUNDRY_API_KEY: '',
    FOUNDRY_MODEL_DEPLOYMENT: '',
    APPLICATIONINSIGHTS_CONNECTION_STRING: '',
    APPLICATIONINSIGHTS_ENABLED: 'false'
  };

  await new Promise((resolve, reject) => {
    server = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${log}`)), 15000);
    server.stdout.on('data', d => {
      log += d;
      if (log.includes('DevPulse API:')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.stderr.on('data', d => { log += d; });
    server.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Server exited ${code}: ${log}`));
    });
  });

  t.after(async () => {
    if (server && server.exitCode === null) {
      await new Promise(resolve => {
        server.once('exit', resolve);
        server.kill();
      });
    }
    await rm(dir, { recursive: true, force: true });
  });

  const apiCall = async (route, method = 'GET', body, cookie = '') => {
    const res = await fetch(`http://127.0.0.1:${srvPort}/api${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
    return { status: res.status, data: await res.json(), cookie: setCookie };
  };

  // Unauthenticated access to protected AI & entitlement routes is rejected with 401
  assert.equal((await apiCall('/ai/health')).status, 401);
  assert.equal((await apiCall('/entitlements')).status, 401);
  assert.equal((await apiCall('/ai/xyz/chat', 'POST', { message: 'Hi' })).status, 401);
  assert.equal((await apiCall('/ai/mentor/chat', 'POST', { message: 'Hi' })).status, 401);

  // Public health & status return safe diagnostics with zero secrets
  const sysHealth = await apiCall('/health');
  assert.equal(sysHealth.status, 200);
  assert.equal(sysHealth.data.ok, true);
  assert.equal(sysHealth.data.ai.configured, false);
  assert.equal(sysHealth.data.monitoring.provider, 'azure-application-insights');

  // Initialize authenticated session
  const session = await apiCall('/session');
  assert.equal(session.status, 200);
  const cookie = session.cookie;

  const aiHealth = await apiCall('/ai/health', 'GET', undefined, cookie);
  assert.equal(aiHealth.status, 503);
  assert.equal(aiHealth.data.ok, false);
  assert.equal(aiHealth.data.status, 'misconfigured');

  // Input validation runs cleanly over HTTP
  const emptyPrompt = await apiCall('/ai/xyz/chat', 'POST', { message: '   ' }, cookie);
  assert.equal(emptyPrompt.status, 400);
  assert.equal(emptyPrompt.data.code, 'INVALID_PROMPT');

  const proGate = await apiCall('/ai/mentor/chat', 'POST', { message: 'Mock interview', mode: 'interview_prep' }, cookie);
  assert.equal(proGate.status, 403);
  assert.equal(proGate.data.code, 'PRO_FEATURE_REQUIRED');

  // Server never trusts frontend-supplied quota/plan values in request body
  const entitlementsRes = await apiCall('/entitlements', 'GET', undefined, cookie);
  assert.equal(entitlementsRes.status, 200);
  assert.equal(entitlementsRes.data.plan, 'free');
  assert.equal(entitlementsRes.data.aiQuota.shared.limit, 2);

  const spoofAttempt = await apiCall('/ai/xyz/chat', 'POST', {
    message: 'How does CodeLens work?',
    plan: 'pro_max',
    quota: { limit: 9999, remaining: 9999 }
  }, cookie);
  assert.equal(spoofAttempt.status, 503);
  assert.equal(spoofAttempt.data.code, 'AI_NOT_CONFIGURED');
  assert.match(spoofAttempt.data.error, /Azure AI Foundry is not configured/);
});

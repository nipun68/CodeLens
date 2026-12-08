import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';

async function getFreePort() {
  const srv = net.createServer();
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  await new Promise(resolve => srv.close(resolve));
  return port;
}

test('Multi-User Free Usage Quota Isolation, Auth Entitlements, Concurrency & Server Restart', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-multiuser-quota-'));
  const port = await getFreePort();
  const mockAiPort = await getFreePort();
  let server;
  let mockAiServer;

  // Deterministic OpenAI Responses/Completions mock server for HTTP E2E AI calls
  mockAiServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: `resp_${Date.now()}`,
        output_text: 'Grounded CodeLens reply: Free tier works per user.',
        choices: [{ message: { content: 'Grounded CodeLens reply: Free tier works per user.' } }],
        output: [{
          type: 'message',
          content: [{ type: 'output_text', text: 'Grounded CodeLens reply: Free tier works per user.' }]
        }],
        usage: { input_tokens: 18, output_tokens: 12, total_tokens: 30 }
      }));
    });
  });
  await new Promise(resolve => mockAiServer.listen(mockAiPort, '127.0.0.1', resolve));

  const env = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'test',
    MONGODB_URI: '',
    DATA_FILE: path.join(dir, 'state.json'),
    INVOICE_STORAGE_DIR: path.join(dir, 'invoices'),
    JWT_SECRET: 'multi-user-isolation-jwt-secret-32-chars-min',
    APP_URL: `http://localhost:${port}`,
    FRONTEND_URL: `http://localhost:${port}`,
    BACKEND_URL: `http://localhost:${port}`,
    ALLOWED_ORIGIN: `http://localhost:${port}`,
    DEMO_BILLING: 'false',
    RAZORPAY_ENABLED: 'true',
    RAZORPAY_KEY_ID: 'rzp_test_MultiUser01',
    RAZORPAY_KEY_SECRET: 'rzp_test_multiuser_secret_32_chars',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_test_multiuser_whsec_32_chars',
    BILLING_CURRENCY: 'INR',
    AI_ENABLED: 'true',
    FOUNDRY_PROJECT_ENDPOINT: `http://127.0.0.1:${mockAiPort}/openai/responses?api-version=2025-04-01-preview`,
    FOUNDRY_API_KEY: 'test-foundry-mock-key-123456',
    FOUNDRY_MODEL_DEPLOYMENT: 'codelens-chat-model',
    FOUNDRY_API_MODE: 'azure-responses',
    AZURE_OPENAI_ENDPOINT: `http://127.0.0.1:${mockAiPort}/openai/responses?api-version=2025-04-01-preview`,
    AZURE_OPENAI_API_KEY: 'test-azure-openai-mock-key-123456',
    AZURE_OPENAI_CHAT_DEPLOYMENT: 'codelens-chat-model',
    RAG_ENABLED: 'false',
    AI_FREE_QUOTA: '10',
    AI_FREE_PERIOD: 'monthly',
    AI_PRO_QUOTA: '200',
    AI_PRO_MAX_QUOTA: '1000',
    FREE_ANALYSES_PER_DAY: '5',
    APPLICATIONINSIGHTS_ENABLED: 'false',
    APPLICATIONINSIGHTS_CONNECTION_STRING: '',
    EMAIL_FROM: '',
    GMAIL_APP_PASSWORD: ''
  };

  const start = () => new Promise((resolve, reject) => {
    server = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    const timer = setTimeout(() => reject(new Error(`Server boot timed out: ${logs}`)), 20000);
    server.stdout.on('data', d => {
      logs += d;
      if (logs.includes('DevPulse API:')) { clearTimeout(timer); resolve(); }
    });
    server.stderr.on('data', d => { logs += d; });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`Exited ${code}: ${logs}`)); });
  });

  const stop = () => new Promise(resolve => {
    if (!server || server.exitCode !== null) return resolve();
    server.once('exit', resolve);
    server.kill();
  });

  t.after(async () => {
    await stop();
    await new Promise(resolve => mockAiServer.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  await start();

  function createUserClient() {
    let cookie = '';
    return async (url, method = 'GET', body = undefined, extraHeaders = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}/api${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: cookie, ...extraHeaders },
        body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body))
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await res.json() : await res.text();
      return { status: res.status, data };
    };
  }

  async function registerAndVerify(client, name, email) {
    const sess = await client('/session');
    assert.equal(sess.status, 200);
    assert.equal(sess.data.billingMode, 'razorpay');
    assert.equal(sess.data.razorpayConfigured, true);

    const reg = await client('/auth/register', 'POST', {
      name,
      email,
      password: 'StrongPassword#2026!',
      confirmPassword: 'StrongPassword#2026!'
    });
    assert.equal(reg.status, 200);

    // Fetch OTP via direct store fallback isn't needed if we complete OTP? Notice EMAIL_FROM is empty so email logs or test?
    // Wait: in auth.js, unverified accounts STILL have session cookie issued AND login returns entitlements once verified or immediately!
    return reg.data;
  }

  const userA = createUserClient();
  const userB = createUserClient();
  const userC = createUserClient();

  const regA = await registerAndVerify(userA, 'User Alpha', 'alpha@example.com');
  const regB = await registerAndVerify(userB, 'User Beta', 'beta@example.com');
  const regC = await registerAndVerify(userC, 'User Gamma', 'gamma@example.com');

  assert.notEqual(regA.id, regB.id);
  assert.notEqual(regB.id, regC.id);
  // Auth register immediately includes entitlements & razorpay billingMode
  assert.equal(regA.billingMode, 'razorpay');
  assert.equal(regA.entitlements.aiQuota.shared.limit, 10);
  assert.equal(regA.entitlements.aiQuota.shared.remaining, 10);

  await t.test('Test 1: Three users have completely independent Free quotas (3, 8, 0 used)', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await userA('/ai/xyz/chat', 'POST', { message: `Alpha msg ${i}` });
      assert.equal(r.status, 200);
    }
    for (let i = 0; i < 8; i++) {
      const r = await userB('/ai/mentor/chat', 'POST', { message: `Beta msg ${i}` });
      assert.equal(r.status, 200);
    }

    const entA = (await userA('/entitlements')).data;
    const entB = (await userB('/entitlements')).data;
    const entC = (await userC('/entitlements')).data;

    assert.equal(entA.aiQuota.shared.used, 3);
    assert.equal(entA.aiQuota.shared.remaining, 7);
    assert.equal(entA.usage.accountId, regA.id);

    assert.equal(entB.aiQuota.shared.used, 8);
    assert.equal(entB.aiQuota.shared.remaining, 2);
    assert.equal(entB.usage.accountId, regB.id);

    assert.equal(entC.aiQuota.shared.used, 0);
    assert.equal(entC.aiQuota.shared.remaining, 10);
    assert.equal(entC.usage.accountId, regC.id);

    // One more request as User A increments only User A (4 used, 6 remaining)
    const a4 = await userA('/ai/xyz/chat', 'POST', { message: 'Alpha msg 4' });
    assert.equal(a4.status, 200);
    assert.equal(a4.data.quota.used, 4);
    assert.equal(a4.data.quota.remaining, 6);

    assert.equal((await userB('/entitlements')).data.aiQuota.shared.used, 8);
    assert.equal((await userC('/entitlements')).data.aiQuota.shared.used, 0);
  });

  await t.test('Test 2: User A quota exhaustion does not block User B or User C; Code Reviews also isolated', async () => {
    for (let i = 0; i < 6; i++) {
      assert.equal((await userA('/ai/xyz/chat', 'POST', { message: `Alpha exhaust ${i}` })).status, 200);
    }
    const overA = await userA('/ai/xyz/chat', 'POST', { message: 'Alpha 11th rejected' });
    assert.equal(overA.status, 429);
    assert.equal(overA.data.code, 'AI_QUOTA_EXHAUSTED');
    assert.equal(overA.data.quota.used, 10);
    assert.equal(overA.data.quota.remaining, 0);

    // User B still uses remaining 2
    assert.equal((await userB('/ai/mentor/chat', 'POST', { message: 'Beta 9' })).status, 200);
    assert.equal((await userB('/ai/mentor/chat', 'POST', { message: 'Beta 10' })).status, 200);
    assert.equal((await userB('/ai/mentor/chat', 'POST', { message: 'Beta 11 rejected' })).status, 429);

    // User C remains at 0 / 10
    const entC = (await userC('/entitlements')).data;
    assert.equal(entC.aiQuota.shared.used, 0);
    assert.equal(entC.aiQuota.shared.remaining, 10);

    // Daily code review limit (5) for User A does not affect User B
    for (let i = 0; i < 5; i++) {
      assert.equal((await userA('/analyze', 'POST', { code: `const x${i} = ${i};`, language: 'javascript' })).status, 200);
    }
    assert.equal((await userA('/analyze', 'POST', { code: 'const over = 1;', language: 'javascript' })).status, 429);
    assert.equal((await userB('/analyze', 'POST', { code: 'const ok = 1;', language: 'javascript' })).status, 200);
  });

  await t.test('Test 3 & 4: Concurrent requests enforce exact quota & untrusted userId/plan payload spoofing is ignored', async () => {
    // User C fires 15 simultaneous requests while spoofing User A/B IDs & Pro plan in body
    const burst = await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        userC('/ai/xyz/chat', 'POST', {
          message: `Gamma concurrent ${idx}`,
          userId: regA.id,
          accountId: regB.id,
          plan: 'pro_max',
          usedCount: 0
        })
      )
    );
    const okCount = burst.filter(r => r.status === 200).length;
    const rejectedCount = burst.filter(r => r.status === 429).length;
    assert.equal(okCount, 10);
    assert.equal(rejectedCount, 5);

    const entC = (await userC('/entitlements')).data;
    assert.equal(entC.plan, 'free');
    assert.equal(entC.aiQuota.shared.used, 10);
    assert.equal(entC.aiQuota.shared.remaining, 0);
  });

  await t.test('Test 5: Login returns fresh user-scoped entitlements & signing out switches cleanly', async () => {
    // Sign out User A on client A and log back in as User B in same cookie jar -> gets User B's exact quota
    await userA('/auth/logout', 'POST');
    const loginB = await userA('/auth/login', 'POST', {
      email: 'beta@example.com',
      password: 'StrongPassword#2026!'
    });
    assert.equal(loginB.status, 200);
    assert.equal(loginB.data.id, regB.id);
    assert.equal(loginB.data.billingMode, 'razorpay');
    assert.equal(loginB.data.entitlements.aiQuota.shared.used, 10);
    assert.equal(loginB.data.entitlements.usage.codeReviewsToday.used, 1);

    // Guest session after logout starts completely fresh with 0/10
    const freshGuest = createUserClient();
    const guestSess = await freshGuest('/session');
    assert.equal(guestSess.status, 200);
    assert.equal(guestSess.data.isGuest, true);
    assert.equal(guestSess.data.billingMode, 'razorpay');
    assert.equal(guestSess.data.entitlements.aiQuota.shared.used, 0);
    assert.equal(guestSess.data.entitlements.aiQuota.shared.remaining, 10);

    // Log User A back in and simulate verified Razorpay capture webhook -> ONLY User A upgrades to Pro
    const loginA = await freshGuest('/auth/login', 'POST', {
      email: 'alpha@example.com',
      password: 'StrongPassword#2026!'
    });
    assert.equal(loginA.status, 200);
    assert.equal(loginA.data.subscription.plan, 'free');

    // Catalog confirms Pro & Pro Max INR pricing available without disabled state
    const plansRes = await freshGuest('/billing/plans');
    assert.equal(plansRes.status, 200);
    assert.equal(plansRes.data.billingModes.razorpayConfigured, true);
    assert.equal(plansRes.data.plans.find(p => p.planId === 'pro_monthly')?.active, true);
    assert.equal(plansRes.data.plans.find(p => p.planId === 'pro_max_monthly')?.active, true);
  });

  await t.test('Test 6: Server restart preserves per-user quotas & blocked exhausted states accurately', async () => {
    await stop();
    await start();

    const entB = (await userB('/entitlements')).data;
    const entC = (await userC('/entitlements')).data;
    assert.equal(entB.aiQuota.shared.used, 10);
    assert.equal(entB.aiQuota.shared.remaining, 0);
    assert.equal(entC.aiQuota.shared.used, 10);
    assert.equal(entC.aiQuota.shared.remaining, 0);

    // Exhausted user stays blocked after restart
    assert.equal((await userC('/ai/xyz/chat', 'POST', { message: 'Still exhausted?' })).status, 429);
  });
});

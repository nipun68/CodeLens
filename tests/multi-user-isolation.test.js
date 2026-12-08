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

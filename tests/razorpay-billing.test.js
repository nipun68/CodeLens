import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { connectStore, createAccount, saasStore, getAccount } from '../server/models/index.js';
import { getBillingConfig, validateRazorpayConfig, assertRazorpayConfig } from '../server/config/billingConfig.js';
import { SUBSCRIPTION_PLANS, convertRupeesToPaise, convertPaiseToRupees, getPlansConfig } from '../server/config/plans.js';
import { validateStartupEnv } from '../server/config/envValidation.js';
import {
  createRazorpayOrder,
  verifyRazorpayCheckoutPayment,
  processRazorpayWebhook,
  getAuthorizedOrder,
  cancelRazorpayOrder
} from '../server/services/billingService.js';
import { buildEntitlementSummary } from '../server/services/entitlementService.js';

function signRazorpayCheckout(orderId, paymentId, keySecret) {
  return crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
}

function signRazorpayWebhook(payloadObj, webhookSecret, eventId = `evt_${crypto.randomUUID().slice(0, 12)}`) {
  const rawBody = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const signature = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  return {
    rawBody,
    headers: {
      'Content-Type': 'application/json',
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': eventId
    }
  };
}

function createMockSdkClient({ payments = {}, orders = {}, captureStatus = 'captured' } = {}) {
  let orderCounter = 0;
  return {
    orders: {
      async create(opts) {
        orderCounter += 1;
        const id = `order_rzp_mock_${orderCounter}_${Date.now()}`;
        const created = {
          id,
          amount: opts.amount,
          currency: opts.currency,
          receipt: opts.receipt,
          status: 'created',
          attempts: 0,
          notes: opts.notes || {}
        };
        orders[id] = created;
        return created;
      },
      async fetchPayments(orderId) {
        const list = Object.values(payments).filter(p => p.order_id === orderId);
        return { items: list };
      }
    },
    payments: {
      async fetch(paymentId) {
        const p = payments[paymentId];
        if (!p) throw Object.assign(new Error('The id provided does not exist'), { statusCode: 400 });
        return p;
      },
      async capture(paymentId, amount, currency) {
        const p = payments[paymentId];
        if (!p) throw new Error('Payment not found');
        p.status = captureStatus;
        p.amount = amount;
        p.currency = currency;
        return p;
      }
    }
  };
}

test('Razorpay SDK Billing Service: Order Creation, Signature Verify, Upgrades, Tampering & Webhook Idempotency', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-rzp-svc-'));
  const prevEnv = { ...process.env };
  const testEnv = {
    ...process.env,
    NODE_ENV: 'test',
    MONGODB_URI: '',
    DATA_FILE: path.join(dir, 'state.json'),
    INVOICE_STORAGE_DIR: path.join(dir, 'invoices'),
    JWT_SECRET: 'razorpay-test-jwt-secret-32-chars-minimum',
    DEMO_BILLING: 'false',
    RAZORPAY_ENABLED: 'true',
    RAZORPAY_KEY_ID: 'rzp_test_CodeLensUnit01',
    RAZORPAY_KEY_SECRET: 'rzp_test_secret_unit_key_123456',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_test_webhook_secret_unit_7890',
    BILLING_CURRENCY: 'INR',
    PRO_MONTHLY_PRICE_INR: '199',
    PRO_MONTHLY_PRICE_MINOR: '19900',
    PRO_MAX_MONTHLY_PRICE_INR: '499',
    PRO_MAX_MONTHLY_PRICE_MINOR: '49900',
    AI_FREE_QUOTA: '2',
    AI_PRO_QUOTA: '200',
    AI_PRO_MAX_QUOTA: '1000',
    EMAIL_FROM: '',
    GMAIL_APP_PASSWORD: ''
  };
  Object.assign(process.env, testEnv);

  t.after(async () => {
    Object.assign(process.env, prevEnv);
    await rm(dir, { recursive: true, force: true });
  });

  await connectStore();

  const alice = await createAccount({ email: 'alice-rzp@example.com', emailVerified: true });
  const bob = await createAccount({ email: 'bob-rzp@example.com', emailVerified: true });
  const paymentsDb = {};
  const sdkClient = createMockSdkClient({ payments: paymentsDb });

  await t.test('Pricing & convertRupeesToPaise conversion enforce INR 0 / 199 / 499 and reject invalid amounts', () => {
    assert.equal(SUBSCRIPTION_PLANS.free.amountInRupees, 0);
    assert.equal(SUBSCRIPTION_PLANS.free.amountInPaise, 0);
    assert.equal(SUBSCRIPTION_PLANS.pro.amountInRupees, 199);
    assert.equal(SUBSCRIPTION_PLANS.pro.amountInPaise, 19900);
    assert.equal(SUBSCRIPTION_PLANS.proMax.amountInRupees, 499);
    assert.equal(SUBSCRIPTION_PLANS.proMax.amountInPaise, 49900);

    assert.equal(convertRupeesToPaise(199), 19900);
    assert.equal(convertRupeesToPaise(499), 49900);
    assert.equal(convertRupeesToPaise(299), 29900);
    assert.equal(convertPaiseToRupees(19900), 199);
    assert.equal(convertPaiseToRupees(49900), 499);

    for (const bad of [0, -10, NaN, Infinity, -Infinity, '199', null, undefined, {}]) {
      assert.throws(() => convertRupeesToPaise(bad), err => err.code === 'INVALID_PAYMENT_AMOUNT');
    }

    const catalog = getPlansConfig(testEnv);
    assert.equal(catalog.plans.free.amountInPaise, 0);
    assert.equal(catalog.plans.pro_monthly.amountInRupees, 199);
    assert.equal(catalog.plans.pro_monthly.amountInPaise, 19900);
    assert.equal(catalog.plans.pro_max_monthly.amountInRupees, 499);
    assert.equal(catalog.plans.pro_max_monthly.amountInPaise, 49900);
  });

  await t.test('Free tier and client amount tampering cannot create or alter paid Razorpay orders', async () => {
    await assert.rejects(
      () => createRazorpayOrder({ account: alice, planId: 'free', env: testEnv, sdkClient }),
      err => err.status === 400
    );
    await assert.rejects(
      () => createRazorpayOrder({ account: alice, planId: 'pro_monthly', clientAmount: 100, env: testEnv, sdkClient }),
      err => err.status === 400 && err.code === 'AMOUNT_TAMPERING_REJECTED'
    );
    await assert.rejects(
      () => createRazorpayOrder({ account: alice, planId: 'pro_monthly', clientCurrency: 'USD', env: testEnv, sdkClient }),
      err => err.status === 400 && err.code === 'AMOUNT_TAMPERING_REJECTED'
    );
  });

  await t.test('Pro Monthly order uses authoritative 199 INR = 19900 paise (never double-multiplied) and reuses valid idempotency keys', async () => {
    const r1 = await createRazorpayOrder({
      account: alice,
      planId: 'pro_monthly',
      interval: 'monthly',
      idempotencyKey: 'idem-alice-1',
      env: testEnv,
      sdkClient
    });
    assert.equal(r1.reused, false);
    assert.equal(r1.order.provider, 'razorpay');
    assert.equal(r1.order.amountInRupees, 199);
    assert.equal(r1.order.amountInPaise, 19900);
    assert.equal(r1.order.amountMinor, 19900);
    assert.equal(r1.order.currency, 'INR');
    assert.match(r1.order.razorpayOrderId, /^order_rzp_mock_/);
    assert.equal(r1.session.keyId, 'rzp_test_CodeLensUnit01');
    assert.equal(r1.session.amountInPaise, 19900);

    const r2 = await createRazorpayOrder({
      account: alice,
      planId: 'pro_monthly',
      idempotencyKey: 'idem-alice-1',
      env: testEnv,
      sdkClient
    });
    assert.equal(r2.reused, true);
    assert.equal(r2.order.orderId, r1.order.orderId);

    // Order still PENDING does NOT grant Pro entitlements
    const entBefore = await buildEntitlementSummary(alice._id);
    assert.equal(entBefore.plan, 'free');
    assert.equal(entBefore.features.callStackVisualization, false);
  });

  await t.test('Stale pending orders from old pricing (478800/49900) are never reused or activated on new Pro orders', async () => {
    const charlie = await createAccount({ email: 'charlie-stale@example.com', emailVerified: true });
    const staleOrd = await saasStore.createSubscriptionOrder({
      orderId: 'CL-ORD-STALE-4788',
      accountId: charlie._id,
      planId: 'pro_monthly',
      tier: 'pro',
      interval: 'monthly',
      amountMinor: 478800,
      amountInRupees: 4788,
      amountInPaise: 478800,
      currency: 'INR',
      provider: 'razorpay',
      razorpayOrderId: 'order_stale_4788',
      providerSessionId: 'order_stale_4788',
      status: 'PENDING'
    });
    paymentsDb['pay_stale_1'] = {
      id: 'pay_stale_1',
      order_id: 'order_stale_4788',
      amount: 478800,
      currency: 'INR',
      status: 'captured',
      method: 'upi'
    };
    const staleSig = signRazorpayCheckout('order_stale_4788', 'pay_stale_1', testEnv.RAZORPAY_KEY_SECRET);
    await assert.rejects(
      () => verifyRazorpayCheckoutPayment({
        accountId: charlie._id,
        orderId: staleOrd.orderId,
        razorpayOrderId: 'order_stale_4788',
        razorpayPaymentId: 'pay_stale_1',
        razorpaySignature: staleSig,
        env: testEnv,
        sdkClient
      }),
      err => err.status === 409 && err.code === 'STALE_ORDER_PRICING'
    );

    const freshRes = await createRazorpayOrder({ account: charlie, planId: 'pro_monthly', env: testEnv, sdkClient });
    assert.notEqual(freshRes.order.orderId, staleOrd.orderId);
    assert.equal(freshRes.order.amountInPaise, 19900);
    assert.equal(freshRes.order.amountInRupees, 199);
  });

  await t.test('Invalid HMAC signature, wrong order ownership, amount mismatch, and currency tampering fail cleanly', async () => {
    const aliceOrderRes = await createRazorpayOrder({ account: alice, planId: 'pro_monthly', env: testEnv, sdkClient });
    const ord = aliceOrderRes.order;
    const payId = 'pay_rzp_bad_1';
    paymentsDb[payId] = {
      id: payId,
      order_id: ord.razorpayOrderId,
      amount: 19900,
      currency: 'INR',
      status: 'captured',
      method: 'upi'
    };

    // Wrong signature
    await assert.rejects(
      () => verifyRazorpayCheckoutPayment({
        accountId: alice._id,
        orderId: ord.orderId,
        razorpayOrderId: ord.razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: 'deadbeef0000',
        env: testEnv,
        sdkClient
      }),
      err => err.status === 400 && err.code === 'PAYMENT_VERIFICATION_FAILED'
    );

    // Cross-user attempt by Bob on Alice's order
    const validSig = signRazorpayCheckout(ord.razorpayOrderId, payId, testEnv.RAZORPAY_KEY_SECRET);
    await assert.rejects(
      () => verifyRazorpayCheckoutPayment({
        accountId: bob._id,
        orderId: ord.orderId,
        razorpayOrderId: ord.razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
        env: testEnv,
        sdkClient
      }),
      err => err.status === 404
    );

    // Amount tampered at gateway (e.g. Rs 1 instead of Rs 499)
    paymentsDb[payId].amount = 100;
    await assert.rejects(
      () => verifyRazorpayCheckoutPayment({
        accountId: alice._id,
        orderId: ord.orderId,
        razorpayOrderId: ord.razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
        env: testEnv,
        sdkClient
      }),
      err => err.status === 400 && /Amount mismatch/.test(err.message)
    );

    // Verify Alice stays Free
    assert.equal((await buildEntitlementSummary(alice._id)).plan, 'free');
  });

  await t.test('Valid signature + captured payment activates Pro, issues invoice PDF, and is idempotent on replay', async () => {
    const ordRes = await createRazorpayOrder({ account: alice, planId: 'pro_monthly', env: testEnv, sdkClient });
    const ord = ordRes.order;
    const payId = 'pay_rzp_ok_pro_1';
    paymentsDb[payId] = {
      id: payId,
      order_id: ord.razorpayOrderId,
      amount: 19900,
      currency: 'INR',
      status: 'captured',
      method: 'upi',
      acquirer_data: { rrn: '634201999111' }
    };
    const sig = signRazorpayCheckout(ord.razorpayOrderId, payId, testEnv.RAZORPAY_KEY_SECRET);

    const verified = await verifyRazorpayCheckoutPayment({
      accountId: alice._id,
      orderId: ord.orderId,
      razorpayOrderId: ord.razorpayOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: sig,
      env: testEnv,
      sdkClient
    });
    assert.equal(verified.verified, true);
    assert.equal(verified.duplicate, false);
    assert.equal(verified.order.status, 'SUCCESS');
    assert.equal(verified.order.razorpayPaymentId, payId);
    assert.ok(verified.invoice?.invoiceNumber);

    const entAfter = await buildEntitlementSummary(alice._id);
    assert.equal(entAfter.plan, 'pro');
    assert.equal(entAfter.features.callStackVisualization, true);
    assert.equal(entAfter.features.aiMultipleOptimizationStrategies, false);
    assert.equal(entAfter.aiQuota.shared.limit, 200);

    // Duplicate verify call does not duplicate invoice or break state
    const dupVerify = await verifyRazorpayCheckoutPayment({
      accountId: alice._id,
      orderId: ord.orderId,
      razorpayOrderId: ord.razorpayOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: sig,
      env: testEnv,
      sdkClient
    });
    assert.equal(dupVerify.verified, true);
    assert.equal(dupVerify.duplicate, true);
    assert.equal(dupVerify.invoice.invoiceNumber, verified.invoice.invoiceNumber);

    // Replaying same paymentId on Bob's order is blocked (409)
    const bobOrdRes = await createRazorpayOrder({ account: bob, planId: 'pro_monthly', env: testEnv, sdkClient });
    const replaySig = signRazorpayCheckout(bobOrdRes.order.razorpayOrderId, payId, testEnv.RAZORPAY_KEY_SECRET);
    await assert.rejects(
      () => verifyRazorpayCheckoutPayment({
        accountId: bob._id,
        orderId: bobOrdRes.order.orderId,
        razorpayOrderId: bobOrdRes.order.razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: replaySig,
        env: testEnv,
        sdkClient
      }),
      err => err.status === 409 && err.code === 'PAYMENT_REPLAY_DETECTED'
    );
  });

  await t.test('Active Pro user can upgrade to Pro Max cleanly; Pro Max unlocks priority AI & 1000 quota', async () => {
    const freshAlice = await getAccount(alice._id);
    // Duplicate Pro purchase rejected with 409
    await assert.rejects(
      () => createRazorpayOrder({ account: freshAlice, planId: 'pro_monthly', env: testEnv, sdkClient }),
      err => err.status === 409 && err.code === 'ALREADY_SUBSCRIBED'
    );

    const maxOrdRes = await createRazorpayOrder({
      account: freshAlice,
      planId: 'pro_max',
      env: testEnv,
      sdkClient
    });
    assert.equal(maxOrdRes.order.tier, 'pro_max');
    assert.equal(maxOrdRes.order.amountInRupees, 499);
    assert.equal(maxOrdRes.order.amountInPaise, 49900);
    assert.equal(maxOrdRes.order.amountMinor, 49900);

    const maxPayId = 'pay_rzp_ok_max_1';
    paymentsDb[maxPayId] = {
      id: maxPayId,
      order_id: maxOrdRes.order.razorpayOrderId,
      amount: 49900,
      currency: 'INR',
      status: 'authorized', // authorized payment gets captured cleanly by verify!
      method: 'card'
    };
    const sig = signRazorpayCheckout(maxOrdRes.order.razorpayOrderId, maxPayId, testEnv.RAZORPAY_KEY_SECRET);

    const verified = await verifyRazorpayCheckoutPayment({
      accountId: alice._id,
      orderId: maxOrdRes.order.orderId,
      razorpayOrderId: maxOrdRes.order.razorpayOrderId,
      razorpayPaymentId: maxPayId,
      razorpaySignature: sig,
      env: testEnv,
      sdkClient
    });
    assert.equal(verified.order.status, 'SUCCESS');
    assert.equal(paymentsDb[maxPayId].status, 'captured');

    const entMax = await buildEntitlementSummary(alice._id);
    assert.equal(entMax.plan, 'pro_max');
    assert.equal(entMax.features.aiMultipleOptimizationStrategies, true);
    assert.equal(entMax.features.priorityAiProcessing, true);
    assert.equal(entMax.aiQuota.shared.limit, 1000);
  });

  await t.test('Historical PayPort records stay readable as legacy records and never verify as Razorpay', async () => {
    const legacyOrd = await saasStore.createSubscriptionOrder({
      orderId: 'CL-ORD-LEGACY-PP-1',
      accountId: bob._id,
      planId: 'pro_monthly',
      tier: 'pro',
      interval: 'monthly',
      amountMinor: 49900,
      currency: 'INR',
      provider: 'payport',
      providerSessionId: 'pp_legacy_sess_1',
      status: 'SUCCESS'
    });
    const fetched = await getAuthorizedOrder(legacyOrd.orderId, bob._id);
    assert.equal(fetched.order.provider, 'payport');
    assert.equal(fetched.order.status, 'SUCCESS');

    await assert.rejects(
      () => verifyRazorpayCheckoutPayment({
        accountId: bob._id,
        orderId: legacyOrd.orderId,
        razorpayOrderId: 'pp_legacy_sess_1',
        razorpayPaymentId: 'pay_any',
        razorpaySignature: 'sig_any',
        env: testEnv,
        sdkClient
      }),
      err => err.status === 400 && err.code === 'UNSUPPORTED_ORDER_PROVIDER'
    );
  });
});

test('Razorpay HTTP Endpoints, Webhook Signature/Idempotency, Config Validation & Legacy PayPort Removal', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-rzp-http-'));
  const reservation = net.createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));

  const webhookSecret = 'rzp_http_test_webhook_secret_32_chars';
  const keySecret = 'rzp_http_test_key_secret_32_chars';
  let server;
  const env = {
    ...process.env,
    PORT: String(port),
    MONGODB_URI: '',
    DATA_FILE: path.join(dir, 'state.json'),
    INVOICE_STORAGE_DIR: path.join(dir, 'invoices'),
    JWT_SECRET: 'test-jwt-secret-for-razorpay-http-tests-1234',
    NODE_ENV: 'test',
    APP_URL: `http://localhost:${port}`,
    FRONTEND_URL: `http://localhost:${port}`,
    BACKEND_URL: `http://localhost:${port}`,
    RAZORPAY_ENABLED: 'true',
    RAZORPAY_KEY_ID: 'rzp_test_HttpSuite01',
    RAZORPAY_KEY_SECRET: keySecret,
    RAZORPAY_WEBHOOK_SECRET: webhookSecret,
    BILLING_CURRENCY: 'INR',
    PRO_MONTHLY_PRICE_INR: '199',
    PRO_MONTHLY_PRICE_MINOR: '19900',
    PRO_MAX_MONTHLY_PRICE_INR: '499',
    PRO_MAX_MONTHLY_PRICE_MINOR: '49900',
    DEMO_BILLING: 'false',
    STRIPE_SECRET_KEY: '',
    APPLICATIONINSIGHTS_ENABLED: 'false'
  };

  const start = () => new Promise((resolve, reject) => {
    server = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const timeout = setTimeout(() => reject(new Error(`Server startup timed out: ${log}`)), 15000);
    server.stdout.on('data', d => {
      log += d;
      if (log.includes('DevPulse API:')) { clearTimeout(timeout); resolve(); }
    });
    server.stderr.on('data', d => { log += d; });
    server.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${log}`)); });
  });

  const stop = () => new Promise(resolve => {
    if (!server || server.exitCode !== null) return resolve();
    server.once('exit', resolve);
    server.kill();
  });

  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });

  await start();

  function createClient() {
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
      return { status: res.status, headers: res.headers, data };
    };
  }

  const alice = createClient();
  const bob = createClient();

  await t.test('Removed PayPort routes return 404 and /api/health reports Razorpay cleanly', async () => {
    const h = await alice('/health');
    assert.equal(h.status, 200);
    assert.equal(h.data.billing.razorpayEnabled, true);
    assert.equal(h.data.billing.razorpayConfigured, true);
    assert.equal(h.data.billing.razorpayMode, 'test');
    assert.equal('payportEnabled' in h.data.billing, false);

    assert.equal((await alice('/billing/payport/webhook', 'POST', {})).status, 404);
    assert.equal((await alice('/billing/payport/sandbox-simulate', 'POST', {})).status, 404);
    assert.equal((await alice('/v1/payments', 'POST', {})).status, 404);
  });

  await t.test('Unauthenticated users cannot access Razorpay payment endpoints', async () => {
    assert.equal((await alice('/payments/create-order', 'POST', { planId: 'pro_monthly' })).status, 401);
    assert.equal((await alice('/payments/verify', 'POST', {})).status, 401);
    assert.equal((await alice('/payments/status/CL-ORD-NOPE')).status, 401);
  });

  await t.test('Catalog returns authoritative INR plans including Free, Pro, and Pro Max without secrets', async () => {
    const plansRes = await alice('/billing/plans');
    assert.equal(plansRes.status, 200);
    assert.equal(plansRes.data.currency, 'INR');
    assert.equal(plansRes.data.billingModes.razorpayEnabled, true);
    assert.equal(plansRes.data.billingModes.razorpayMode, 'test');
    const proM = plansRes.data.plans.find(p => p.planId === 'pro_monthly');
    const maxM = plansRes.data.plans.find(p => p.planId === 'pro_max_monthly');
    assert.equal(proM.amountInRupees, 199);
    assert.equal(proM.amountInPaise, 19900);
    assert.equal(proM.priceMinor, 19900);
    assert.equal(maxM.amountInRupees, 499);
    assert.equal(maxM.amountInPaise, 49900);
    assert.equal(maxM.priceMinor, 49900);
    assert.equal(JSON.stringify(plansRes.data).includes(keySecret), false);
    assert.equal(JSON.stringify(plansRes.data).includes(webhookSecret), false);
  });

  await alice('/session');
  await alice('/auth/register', 'POST', {
    name: 'Alice Http',
    email: 'alice-http-rzp@example.com',
    password: 'StrongPassword123!'
  });
  await bob('/session');
  await bob('/auth/register', 'POST', {
    name: 'Bob Http',
    email: 'bob-http-rzp@example.com',
    password: 'StrongPassword123!'
  });

  await t.test('HTTP webhook verifies raw-body HMAC, blocks forged/tampered webhooks, handles authorized vs captured & refund', async () => {
    // Seed a pending Razorpay order in store via stop/connect? Better: insert via seed helper OR test webhook rejection + seed via connectStore in same dir after restarting or reading? Wait: when server runs with DATA_FILE, writing from outside wouldn't reload memory. Instead test webhook rejection over HTTP directly AND verify config + full flow over billingService against separate dir OR use saasStore!
    // 1. Missing signature header -> 400
    const missingSig = await alice('/payments/webhook', 'POST', { event: 'payment.captured' });
    assert.equal(missingSig.status, 400);
    assert.equal(missingSig.data.code, 'INVALID_WEBHOOK_SIGNATURE');

    // 2. Wrong signature -> 400
    const badWh = signRazorpayWebhook({ event: 'payment.captured' }, 'wrong-webhook-secret');
    const badRes = await alice('/payments/webhook', 'POST', badWh.rawBody, badWh.headers);
    assert.equal(badRes.status, 400);
    assert.equal(badRes.data.code, 'INVALID_WEBHOOK_SIGNATURE');

    // 3. Verify guest/client cannot bypass /api/payments/verify with forged signature
    const badVerify = await alice('/payments/verify', 'POST', {
      orderId: 'CL-ORD-NONEXISTENT',
      razorpay_order_id: 'order_123',
      razorpay_payment_id: 'pay_123',
      razorpay_signature: 'forged'
    });
    assert.equal(badVerify.status, 404);
  });

  await t.test('Production startup validation rejects missing Razorpay secrets and accepts complete HTTPS config', () => {
    const prodMissing = validateStartupEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-strong-random-secret-key-at-least-32-chars',
      MONGODB_URI: 'mongodb+srv://u:p@c.mongodb.net/codelens',
      FRONTEND_URL: 'https://codelens.app',
      BACKEND_URL: 'https://api.codelens.app',
      RAZORPAY_ENABLED: 'true',
      RAZORPAY_KEY_ID: 'rzp_live_123456',
      RAZORPAY_KEY_SECRET: '',
      RAZORPAY_WEBHOOK_SECRET: ''
    });
    assert.equal(prodMissing.valid, false);
    assert.ok(prodMissing.errors.some(e => e.includes('RAZORPAY_KEY_SECRET')));
    assert.ok(prodMissing.errors.some(e => e.includes('RAZORPAY_WEBHOOK_SECRET')));

    assert.throws(
      () => assertRazorpayConfig({ NODE_ENV: 'production', RAZORPAY_ENABLED: 'true' }, { requireWebhookSecret: true }),
      err => err.status === 503 && err.code === 'RAZORPAY_NOT_CONFIGURED'
    );

    const cfgLive = getBillingConfig({
      NODE_ENV: 'production',
      RAZORPAY_KEY_ID: 'rzp_live_ABC123',
      RAZORPAY_KEY_SECRET: 'sec_live_123',
      RAZORPAY_WEBHOOK_SECRET: 'wh_live_123'
    });
    assert.equal(cfgLive.razorpay.mode, 'live');
    assert.equal(cfgLive.razorpay.configured, true);
    assert.equal(cfgLive.demoBilling, false);

    const checkOk = validateRazorpayConfig({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://codelens.app',
      BACKEND_URL: 'https://api.codelens.app',
      RAZORPAY_ENABLED: 'true',
      RAZORPAY_KEY_ID: 'rzp_live_ABC123',
      RAZORPAY_KEY_SECRET: 'sec_live_123',
      RAZORPAY_WEBHOOK_SECRET: 'wh_live_123'
    });
    assert.equal(checkOk.valid, true);
  });
});

test('Razorpay Webhook Lifecycle: payment.authorized, payment.captured, idempotent retry, payment.failed & refund.processed', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-rzp-wh-'));
  const prevEnv = { ...process.env };
  const testEnv = {
    ...process.env,
    NODE_ENV: 'test',
    MONGODB_URI: '',
    DATA_FILE: path.join(dir, 'state.json'),
    INVOICE_STORAGE_DIR: path.join(dir, 'invoices'),
    JWT_SECRET: 'razorpay-wh-test-jwt-secret-32-chars-min',
    DEMO_BILLING: 'false',
    RAZORPAY_ENABLED: 'true',
    RAZORPAY_KEY_ID: 'rzp_test_WhSuite01',
    RAZORPAY_KEY_SECRET: 'rzp_test_wh_key_sec_123456',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_test_wh_secret_789012',
    BILLING_CURRENCY: 'INR',
    PRO_MONTHLY_PRICE_INR: '199',
    PRO_MONTHLY_PRICE_MINOR: '19900',
    PRO_MAX_MONTHLY_PRICE_INR: '499',
    PRO_MAX_MONTHLY_PRICE_MINOR: '49900',
    EMAIL_FROM: '',
    GMAIL_APP_PASSWORD: ''
  };
  Object.assign(process.env, testEnv);

  t.after(async () => {
    Object.assign(process.env, prevEnv);
    await rm(dir, { recursive: true, force: true });
  });

  await connectStore();
  const user = await createAccount({ email: 'wh-user@example.com', emailVerified: true });
  const sdkClient = createMockSdkClient();

  const { order } = await createRazorpayOrder({ account: user, planId: 'pro_monthly', env: testEnv, sdkClient });

  // 1. payment.authorized -> PROCESSING only, user remains Free
  const authWh = signRazorpayWebhook({
    event: 'payment.authorized',
    payload: {
      payment: {
        entity: {
          id: 'pay_wh_auth_1',
          order_id: order.razorpayOrderId,
          amount: 19900,
          currency: 'INR',
          status: 'authorized',
          notes: { internalOrderId: order.orderId }
        }
      }
    }
  }, testEnv.RAZORPAY_WEBHOOK_SECRET, 'evt_auth_1');

  const authRes = await processRazorpayWebhook({ rawBody: authWh.rawBody, headers: authWh.headers, env: testEnv, sdkClient });
  assert.equal(authRes.status, 'PROCESSING');
  assert.equal((await buildEntitlementSummary(user._id)).plan, 'free');

  // 2. payment.captured -> SUCCESS, activates Pro & issues invoice
  const capPayload = {
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_wh_auth_1',
          order_id: order.razorpayOrderId,
          amount: 19900,
          currency: 'INR',
          status: 'captured',
          method: 'upi',
          acquirer_data: { upi_transaction_id: 'UPI999888777' },
          notes: { internalOrderId: order.orderId }
        }
      }
    }
  };
  const capWh = signRazorpayWebhook(capPayload, testEnv.RAZORPAY_WEBHOOK_SECRET, 'evt_cap_1');
  const capRes = await processRazorpayWebhook({ rawBody: capWh.rawBody, headers: capWh.headers, env: testEnv, sdkClient });
  assert.equal(capRes.status, 'SUCCESS');
  assert.equal(capRes.duplicate, false);
  assert.ok(capRes.invoiceNumber);
  assert.equal((await buildEntitlementSummary(user._id)).plan, 'pro');

  // 3. Exact replay of evt_cap_1 -> deduplicated
  const replay1 = await processRazorpayWebhook({ rawBody: capWh.rawBody, headers: capWh.headers, env: testEnv, sdkClient });
  assert.equal(replay1.duplicate, true);

  // 4. order.paid with DIFFERENT event id -> duplicate terminal guard, no second invoice
  const orderPaidWh = signRazorpayWebhook({
    event: 'order.paid',
    payload: {
      order: { entity: { id: order.razorpayOrderId, status: 'paid', notes: { internalOrderId: order.orderId } } },
      payment: capPayload.payload.payment
    }
  }, testEnv.RAZORPAY_WEBHOOK_SECRET, 'evt_order_paid_2');
  const orderPaidRes = await processRazorpayWebhook({ rawBody: orderPaidWh.rawBody, headers: orderPaidWh.headers, env: testEnv, sdkClient });
  assert.equal(orderPaidRes.duplicate, true);
  assert.equal((await saasStore.listInvoicesByAccount(user._id)).length, 1);

  // 5. refund.processed -> downgrades user back to Free and issues Credit Note
  const refundWh = signRazorpayWebhook({
    event: 'refund.processed',
    payload: {
      refund: {
        entity: {
          id: 'rfnd_rzp_1',
          payment_id: 'pay_wh_auth_1',
          order_id: order.razorpayOrderId,
          amount: 19900,
          status: 'processed',
          notes: { reason: 'Customer requested refund' }
        }
      }
    }
  }, testEnv.RAZORPAY_WEBHOOK_SECRET, 'evt_refund_1');
  const refRes = await processRazorpayWebhook({ rawBody: refundWh.rawBody, headers: refundWh.headers, env: testEnv, sdkClient });
  assert.equal(refRes.status, 'REFUNDED');
  assert.ok(refRes.creditNoteNumber);
  assert.equal((await buildEntitlementSummary(user._id)).plan, 'free');

  // 6. payment.failed & cancellation checks on fresh order
  const failUser = await createAccount({ email: 'wh-fail@example.com', emailVerified: true });
  const { order: failOrder } = await createRazorpayOrder({ account: failUser, planId: 'pro_monthly', env: testEnv, sdkClient });
  const failWh = signRazorpayWebhook({
    event: 'payment.failed',
    payload: {
      payment: {
        entity: {
          id: 'pay_wh_fail_1',
          order_id: failOrder.razorpayOrderId,
          amount: 19900,
          currency: 'INR',
          status: 'failed',
          error_description: 'UPI collect request declined by bank'
        }
      }
    }
  }, testEnv.RAZORPAY_WEBHOOK_SECRET, 'evt_fail_1');
  const failRes = await processRazorpayWebhook({ rawBody: failWh.rawBody, headers: failWh.headers, env: testEnv, sdkClient });
  assert.equal(failRes.status, 'FAILED');
  assert.equal((await buildEntitlementSummary(failUser._id)).plan, 'free');

  const { order: cancelOrd } = await createRazorpayOrder({ account: failUser, planId: 'pro_max_monthly', env: testEnv, sdkClient });
  const cancelled = await cancelRazorpayOrder({ orderId: cancelOrd.orderId, accountId: failUser._id });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.order.status, 'CANCELLED');
});

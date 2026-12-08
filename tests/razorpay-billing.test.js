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

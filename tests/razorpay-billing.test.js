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

import { randomUUID } from 'node:crypto';
import { withResourceLock } from '../store.js';
import { getPlansConfig, resolvePlanBySelection } from '../config/plans.js';
import { getBillingConfig, assertRazorpayConfig } from '../config/billingConfig.js';
import { getAccount, mutateAccount, saasStore } from '../models/index.js';
import { getSubscriptionStatus, buildEntitlementSummary } from './entitlementService.js';
import { PAYMENT_STATUS, assertValidPaymentTransition } from './payments/paymentProvider.js';
import { RazorpayProvider } from './payments/razorpayProvider.js';
import { issueInvoiceForVerifiedPayment, issueCreditNoteForRefund } from './invoiceService.js';
import { sendInvoiceConfirmationEmail } from './emailDeliveryService.js';

function addBillingPeriod(startDate, interval) {
  const end = new Date(startDate.getTime());
  if (interval === 'yearly') {
    end.setUTCFullYear(end.getUTCFullYear() + 1);
  } else {
    end.setUTCMonth(end.getUTCMonth() + 1);
  }
  return end;
}

export function createRazorpayProvider(env = process.env, sdkClient = null) {
  const billingCfg = getBillingConfig(env);
  return new RazorpayProvider({ config: billingCfg.razorpay, sdkClient });
}

export async function getPlansCatalog(env = process.env) {
  const cfg = getPlansConfig(env);
  const billingCfg = getBillingConfig(env);
  return {
    version: cfg.version,
    currency: cfg.currency,
    currencySymbol: cfg.currencySymbol,
    plans: cfg.list,
    billingModes: {
      razorpayEnabled: billingCfg.razorpay.enabled,
      razorpayConfigured: billingCfg.razorpay.configured,
      razorpayMode: billingCfg.razorpay.mode,
      stripeEnabled: billingCfg.stripeConfigured,
      demoBilling: billingCfg.demoBilling
    }
  };
}

/**
 * Atomically transitions a non-terminal verified Razorpay order to SUCCESS, updates transaction,
 * activates UserSubscription + Account.state.subscription, issues immutable invoice PDF,
 * and sends email confirmation. Safe across /verify and webhook retries.
 */
async function activateVerifiedPaymentForOrder({
  order,
  tx = null,
  paymentCheck,
  deliveryId = null,
  signatureVerified = false,
  env = process.env,
  emailTransportOverride = null,
  reason = 'Verified Razorpay payment'
}) {
  const allowedFrom = [PAYMENT_STATUS.CREATED, PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING];
  const now = new Date();
  const razorpayPaymentId = paymentCheck.razorpayPaymentId || paymentCheck.providerPaymentId || null;
  const razorpayOrderId = paymentCheck.razorpayOrderId || order.razorpayOrderId || order.providerSessionId || null;

  const transitionedOrder = await saasStore.updateSubscriptionOrder(
    order.orderId,
    {
      status: PAYMENT_STATUS.SUCCESS,
      gatewayStatus: paymentCheck.gatewayStatus || 'captured',
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignatureVerified: signatureVerified || Boolean(order.razorpaySignatureVerified),
      baseAmountPaise: order.baseAmountPaise ?? order.amountMinor,
      payableAmountPaise: order.payableAmountPaise ?? order.amountMinor,
      paidAt: now
    },
    allowedFrom,
    deliveryId
  );

  if (!transitionedOrder) {
    return { activated: false, duplicate: true, order };
  }

  const periodStart = now;
  const periodEnd = addBillingPeriod(periodStart, order.interval);

  let updatedTx = tx || (await saasStore.getTransactionByOrder(order.orderId));
  if (updatedTx) {
    updatedTx = await saasStore.updatePaymentTransaction(
      updatedTx.transactionId,
      {
        status: PAYMENT_STATUS.SUCCESS,
        gatewayStatus: paymentCheck.gatewayStatus || 'captured',
        razorpayOrderId,
        razorpayPaymentId,
        providerPaymentId: razorpayPaymentId,
        providerReference: paymentCheck.providerReference || razorpayPaymentId,
        baseAmountPaise: updatedTx.baseAmountPaise ?? updatedTx.amountMinor,
        payableAmountPaise: updatedTx.payableAmountPaise ?? updatedTx.amountMinor,
        metadata: {
          ...(updatedTx.metadata || {}),
          paymentMethod: paymentCheck.paymentMethod || null
        },
        paidAt: now
      },
      { status: PAYMENT_STATUS.SUCCESS, at: now.toISOString(), reason },
      deliveryId
    );
  }

  const billingCfg = getBillingConfig(env);
  const graceEnd = billingCfg.razorpay.gracePeriodDays > 0
    ? new Date(periodEnd.getTime() + billingCfg.razorpay.gracePeriodDays * 86400000)
    : null;

  const targetTier = order.tier === 'pro_max' ? 'pro_max' : 'pro';

  await saasStore.upsertUserSubscription(order.accountId, {
    planId: order.planId,
    tier: targetTier,
    status: 'active',
    interval: order.interval,
    provider: 'razorpay',
    providerSubscriptionId: order.orderId,
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
    gracePeriodEnd: graceEnd,
    cancelAtPeriodEnd: false,
    cancelledAt: null,
    lastOrderId: order.orderId,
    planVersion: order.planSnapshot?.version || '2026.1'
  });

  const { account } = await mutateAccount(order.accountId, a => {
    a.state.subscription = {
      plan: targetTier,
      status: 'active',
      interval: order.interval,
      demo: false,
      provider: 'razorpay',
      id: order.orderId,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: periodEnd.toISOString()
    };
  });

  const invResult = await issueInvoiceForVerifiedPayment({
    order: transitionedOrder,
    transaction: updatedTx,
    account,
    periodStart,
    periodEnd,
    env
  });

  // Email delivery must never roll back or fail a verified subscription activation
  let emailDelivery = null;
  try {
    emailDelivery = await sendInvoiceConfirmationEmail({
      account,
      invoice: invResult.invoice,
      pdfBuffer: invResult.pdfBuffer || null,
      transportOverride: emailTransportOverride,
      env
    });
  } catch (err) {
    console.error(`[Billing Email Dispatch Error]: invoice=${invResult.invoice?.invoiceNumber} error=${err.message}`);
    emailDelivery = { sent: false, error: err.message };
  }

  return {
    activated: true,
    duplicate: false,
    order: transitionedOrder,
    transaction: updatedTx,
    invoice: invResult.invoice,
    emailDelivery,
    account
  };
}

/**
 * Resolves the requested paid plan strictly from server-side configuration.
 * Never trusts client-supplied amounts, currencies, or entitlements.
 */
function resolveRequestedPaidPlan({ planId = null, plan = null, tier = null, interval = null }, env = process.env) {
  const selection = String(planId || plan || tier || 'pro').trim().toLowerCase();
  const normalizedInterval = String(interval || 'monthly').trim().toLowerCase();

  if (selection === 'free') {
    throw Object.assign(new Error('Free plan does not require payment checkout.'), { status: 400 });
  }
  if (selection.endsWith('_yearly') || normalizedInterval === 'yearly') {
    throw Object.assign(new Error('Annual billing is disabled. CodeLens Pro (₹199/month) and Pro Max (₹499/month) are billed monthly.'), { status: 400 });
  }

  const resolved = resolvePlanBySelection(selection, 'monthly', env);
  if (!resolved || resolved.tier === 'free' || !resolved.active) {
    throw Object.assign(new Error('Selected subscription plan is not available.'), { status: 400 });
  }
  return { plan: resolved, interval: resolved.interval || 'monthly' };
}

/**
 * Creates a pending SubscriptionOrder, PaymentTransaction, and authoritative Razorpay order.
 * Rejects any attempt by the client to manipulate price, amount, or currency.
 */
export async function createRazorpayOrder({
  account,
  planId = null,
  plan = null,
  tier = null,
  interval = 'monthly',
  workspaceId = null,
  billingDetails = {},
  idempotencyKey = null,
  clientAmount = undefined,
  clientCurrency = undefined,
  env = process.env,
  sdkClient = null
}) {
  if (!account || !account.email) {
    throw Object.assign(new Error('Create and sign in to a registered account before subscribing.'), { status: 403 });
  }

  const billingCfg = assertRazorpayConfig(env);
  const { plan: selectedPlan, interval: effectiveInterval } = resolveRequestedPaidPlan(
    { planId, plan, tier, interval },
    env
  );

  if (String(selectedPlan.currency || '').toUpperCase() !== 'INR') {
    throw Object.assign(
      new Error('Razorpay checkout requires BILLING_CURRENCY=INR with matching paise pricing.'),
      { status: 400, code: 'RAZORPAY_INR_REQUIRED', expose: true }
    );
  }

  if (clientCurrency !== undefined && clientCurrency !== null && String(clientCurrency).trim().toUpperCase() !== 'INR') {
    throw Object.assign(new Error('Currency cannot be overridden by client requests.'), {
      status: 400,
      code: 'AMOUNT_TAMPERING_REJECTED',
      expose: true
    });
  }

  const authoritativePaise = selectedPlan.amountInPaise ?? selectedPlan.priceMinor;
  const authoritativeRupees = selectedPlan.amountInRupees ?? Number((authoritativePaise / 100).toFixed(2));
  if (clientAmount !== undefined && clientAmount !== null) {
    const num = Number(clientAmount);
    if (!Number.isFinite(num) || (num !== authoritativePaise && num !== authoritativeRupees)) {
      throw Object.assign(new Error('Submitted payment amount does not match server plan price.'), {
        status: 400,
        code: 'AMOUNT_TAMPERING_REJECTED',
        expose: true
      });
    }
  }

  return withResourceLock(`checkout:${account._id}`, async () => {
    const subStatus = await getSubscriptionStatus(account);
    if (subStatus?.isActive && !subStatus.cancelAtPeriodEnd) {
      const sameOrHigherActive =
        subStatus.tier === selectedPlan.tier ||
        (subStatus.tier === 'pro_max' && selectedPlan.tier === 'pro');
      if (sameOrHigherActive) {
        throw Object.assign(
          new Error(`You already have an active ${subStatus.planName || 'paid'} subscription. Manage or cancel it first.`),
          {
            status: 409,
            code: 'ALREADY_SUBSCRIBED',
            expose: true
          }
        );
      }
    }

    const buildSessionFromOrder = (ord) => {
      const ordPaise = ord.amountInPaise ?? ord.amountMinor;
      return {
        provider: 'razorpay',
        mode: billingCfg.razorpay.mode,
        keyId: billingCfg.razorpay.keyId,
        razorpayOrderId: ord.razorpayOrderId || ord.providerSessionId,
        providerSessionId: ord.razorpayOrderId || ord.providerSessionId,
        amountInRupees: ord.amountInRupees ?? Number((ordPaise / 100).toFixed(2)),
        amountInPaise: ordPaise,
        amountMinor: ordPaise,
        currency: ord.currency,
        planId: ord.planId,
        tier: ord.tier,
        interval: ord.interval,
        planName: ord.planSnapshot?.name || selectedPlan.name,
        prefill: {
          name: ord.billingDetails?.name || account.state?.profile?.name || 'CodeLens User',
          email: account.email
        }
      };
    };

    if (idempotencyKey) {
      const existingOrder = await saasStore.findOrderByIdempotencyKey(account._id, idempotencyKey);
      if (
        existingOrder &&
        existingOrder.provider === 'razorpay' &&
        existingOrder.razorpayOrderId &&
        existingOrder.planId === selectedPlan.planId &&
        Number(existingOrder.amountInPaise ?? existingOrder.amountMinor) === authoritativePaise
      ) {
        return {
          order: existingOrder,
          session: buildSessionFromOrder(existingOrder),
          reused: true
        };
      }
    }

    // Only reuse pending order if planId, currency, AND exact paise amount match current authoritative pricing
    const activePending = await saasStore.findActivePendingOrder(
      account._id,
      selectedPlan.planId,
      authoritativePaise,
      selectedPlan.currency
    );
    if (activePending && activePending.razorpayOrderId) {
      return {
        order: activePending,
        session: buildSessionFromOrder(activePending),
        reused: true
      };
    }

    const orderId = `CL-ORD-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const provider = createRazorpayProvider(env, sdkClient);

    const pendingOrder = await saasStore.createSubscriptionOrder({
      orderId,
      accountId: account._id,
      workspaceId: workspaceId || account._id,
      planId: selectedPlan.planId,
      tier: selectedPlan.tier,
      interval: effectiveInterval,
      amountMinor: authoritativePaise,
      amountInRupees: authoritativeRupees,
      amountInPaise: authoritativePaise,
      baseAmountPaise: authoritativePaise,
      payableAmountPaise: authoritativePaise,
      currency: selectedPlan.currency,
      provider: 'razorpay',
      status: PAYMENT_STATUS.CREATED,
      idempotencyKey: idempotencyKey || null,
      planSnapshot: {
        planId: selectedPlan.planId,
        tier: selectedPlan.tier,
        name: selectedPlan.name,
        amountInRupees: authoritativeRupees,
        amountInPaise: authoritativePaise,
        priceMinor: authoritativePaise,
        currency: selectedPlan.currency,
        interval: selectedPlan.interval,
        version: selectedPlan.version
      },
      billingDetails: {
        name: String(billingDetails.name || account.state?.profile?.name || 'CodeLens User').slice(0, 120),
        email: account.email,
        address: String(billingDetails.address || '').slice(0, 240),
        state: String(billingDetails.state || '').slice(0, 80),
        gstin: String(billingDetails.gstin || '').slice(0, 20)
      }
    });

    const tx = await saasStore.createPaymentTransaction({
      orderId,
      accountId: account._id,
      workspaceId: workspaceId || account._id,
      provider: 'razorpay',
      amountMinor: authoritativePaise,
      amountInRupees: authoritativeRupees,
      amountInPaise: authoritativePaise,
      baseAmountPaise: authoritativePaise,
      payableAmountPaise: authoritativePaise,
      currency: selectedPlan.currency,
      status: PAYMENT_STATUS.CREATED,
      stateHistory: [{ status: PAYMENT_STATUS.CREATED, at: new Date().toISOString(), reason: 'Order initialized' }]
    });

    try {
      const session = await provider.createCheckoutSession({
        order: pendingOrder,
        customer: {
          name: pendingOrder.billingDetails.name,
          email: account.email
        }
      });

      const updatedOrder = await saasStore.updateSubscriptionOrder(orderId, {
        status: PAYMENT_STATUS.PENDING,
        gatewayStatus: session.gatewayStatus || 'created',
        razorpayOrderId: session.razorpayOrderId,
        providerSessionId: session.razorpayOrderId,
        gatewayMetadata: session.gatewayMetadata || {},
        expiresAt: session.expiresAt
      });

      await saasStore.updatePaymentTransaction(
        tx.transactionId,
        {
          status: PAYMENT_STATUS.PENDING,
          gatewayStatus: session.gatewayStatus || 'created',
          razorpayOrderId: session.razorpayOrderId,
          providerPaymentId: session.razorpayOrderId
        },
        { status: PAYMENT_STATUS.PENDING, at: new Date().toISOString(), reason: `Razorpay order created (${session.mode})` }
      );

      return {
        order: updatedOrder,
        session: buildSessionFromOrder(updatedOrder),
        reused: false
      };
    } catch (err) {
      await saasStore.updateSubscriptionOrder(orderId, { status: PAYMENT_STATUS.FAILED, failureReason: err.message });
      await saasStore.updatePaymentTransaction(
        tx.transactionId,
        { status: PAYMENT_STATUS.FAILED, failureReason: err.message },
        { status: PAYMENT_STATUS.FAILED, at: new Date().toISOString(), reason: err.message }
      );
      throw err;
    }
  });
}

/**
 * Verifies Razorpay Checkout signature + fetches & validates payment status from Razorpay API,
 * prevents cross-user/replay tampering, activates subscription, and issues invoice PDF.
 */
export async function verifyRazorpayCheckoutPayment({
  accountId,
  orderId = null,
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
  env = process.env,
  sdkClient = null,
  emailTransportOverride = null
}) {
  assertRazorpayConfig(env);

  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    throw Object.assign(
      new Error('razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.'),
      { status: 400, code: 'MISSING_VERIFICATION_FIELDS', expose: true }
    );
  }

  let order = orderId
    ? await saasStore.getSubscriptionOrder(orderId)
    : await saasStore.findOrderByProviderSession(razorpayOrderId);

  if (!order && razorpayOrderId) {
    order = await saasStore.findOrderByProviderSession(razorpayOrderId);
  }

  if (!order || order.accountId !== accountId) {
    throw Object.assign(new Error('Order not found.'), { status: 404, code: 'ORDER_NOT_FOUND' });
  }

  if (order.provider !== 'razorpay') {
    throw Object.assign(new Error('Legacy non-Razorpay orders cannot be verified with Razorpay.'), {
      status: 400,
      code: 'UNSUPPORTED_ORDER_PROVIDER'
    });
  }

  if (order.razorpayOrderId !== razorpayOrderId) {
    throw Object.assign(new Error('Razorpay order ID does not match internal order.'), {
      status: 400,
      code: 'ORDER_MISMATCH'
    });
  }

  return withResourceLock(`verify:${order.orderId}`, async () => {
    const freshOrder = await saasStore.getSubscriptionOrder(order.orderId);
    const existingByPayment = await saasStore.findOrderByRazorpayPaymentId(razorpayPaymentId);
    if (existingByPayment && existingByPayment.orderId !== freshOrder.orderId) {
      throw Object.assign(new Error('This Razorpay payment ID is already associated with another order.'), {
        status: 409,
        code: 'PAYMENT_REPLAY_DETECTED'
      });
    }

    const provider = createRazorpayProvider(env, sdkClient);
    const paymentCheck = await provider.verifyPayment({
      order: freshOrder,
      payload: {
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature
      },
      requireSignature: true
    });

    if (!paymentCheck.valid) {
      throw Object.assign(new Error(paymentCheck.reason || 'Razorpay payment verification failed.'), {
        status: 400,
        code: 'PAYMENT_VERIFICATION_FAILED',
        expose: true
      });
    }

    if (freshOrder.status === PAYMENT_STATUS.SUCCESS) {
      const tx = await saasStore.getTransactionByOrder(freshOrder.orderId);
      const invoice =
        (await saasStore.getInvoiceByOrderAndType(freshOrder.orderId, 'invoice')) ||
        (await saasStore.getInvoiceByOrderAndType(freshOrder.orderId, 'receipt'));
      const account = await getAccount(accountId);
      return {
        verified: true,
        duplicate: true,
        order: freshOrder,
        transaction: tx,
        invoice,
        account
      };
    }

    // Do not activate a non-completed order if its pricing is stale compared to active plan pricing
    const currentPlan = resolvePlanBySelection(freshOrder.planId || freshOrder.tier, freshOrder.interval, env);
    if (currentPlan && Number(freshOrder.amountInPaise ?? freshOrder.amountMinor) !== Number(currentPlan.amountInPaise ?? currentPlan.priceMinor)) {
      await saasStore.updateSubscriptionOrder(freshOrder.orderId, {
        status: PAYMENT_STATUS.EXPIRED,
        failureReason: 'Order expired due to plan pricing update'
      });
      throw Object.assign(new Error('Plan pricing has changed since this order was created. Please start a fresh checkout.'), {
        status: 409,
        code: 'STALE_ORDER_PRICING',
        expose: true
      });
    }

    if (
      freshOrder.expiresAt &&
      new Date(freshOrder.expiresAt).getTime() <= Date.now() &&
      [PAYMENT_STATUS.CREATED, PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING].includes(freshOrder.status)
    ) {
      await saasStore.updateSubscriptionOrder(freshOrder.orderId, {
        status: PAYMENT_STATUS.EXPIRED,
        failureReason: 'Checkout session expired prior to verification'
      });
      throw Object.assign(new Error('Checkout order has expired.'), {
        status: 409,
        code: 'CHECKOUT_EXPIRED',
        expose: true
      });
    }

    assertValidPaymentTransition(freshOrder.status, PAYMENT_STATUS.SUCCESS);

    const tx = await saasStore.getTransactionByOrder(freshOrder.orderId);
    const activation = await activateVerifiedPaymentForOrder({
      order: freshOrder,
      tx,
      paymentCheck,
      signatureVerified: true,
      env,
      emailTransportOverride,
      reason: 'Verified Razorpay checkout signature & gateway capture'
    });

    return {
      verified: true,
      duplicate: Boolean(activation.duplicate),
      order: activation.order,
      transaction: activation.transaction,
      invoice: activation.invoice,
      account: activation.account
    };
  });
}

/**
 * Authoritative Razorpay Webhook Handler
 * Processes raw bytes, verifies `x-razorpay-signature` via timing-safe HMAC-SHA256,
 * deduplicates events, validates payment amount/currency, and transitions order atomically.
 */
export async function processRazorpayWebhook({
  rawBody,
  headers,
  env = process.env,
  sdkClient = null,
  emailTransportOverride = null
}) {
  assertRazorpayConfig(env, { requireWebhookSecret: true });
  const provider = createRazorpayProvider(env, sdkClient);
  const verified = provider.verifyWebhook({ rawBody, headers });
  const { deliveryId, eventType, payloadHash, payload } = verified;

  const paymentEntity = payload?.payload?.payment?.entity || null;
  const orderEntity = payload?.payload?.order?.entity || null;
  const refundEntity = payload?.payload?.refund?.entity || null;

  const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id || refundEntity?.order_id || null;
  const razorpayPaymentId = paymentEntity?.id || refundEntity?.payment_id || null;
  const internalOrderId = paymentEntity?.notes?.internalOrderId || orderEntity?.notes?.internalOrderId || null;

  let order = null;
  if (razorpayOrderId) order = await saasStore.findOrderByProviderSession(razorpayOrderId);
  if (!order && internalOrderId) order = await saasStore.getSubscriptionOrder(internalOrderId);
  if (!order && razorpayPaymentId) order = await saasStore.findOrderByRazorpayPaymentId(razorpayPaymentId);

  const claim = await saasStore.claimWebhookDelivery({
    provider: 'razorpay',
    deliveryId,
    eventType,
    orderId: order?.orderId || internalOrderId || razorpayOrderId,
    providerPaymentId: razorpayPaymentId,
    signatureVerified: true,
    payloadHash
  });

  if (!claim.claimed) {
    return { received: true, duplicate: true, deliveryId, existingStatus: claim.existing?.status };
  }

  try {
    if (!order) {
      await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'REJECTED', error: 'Unknown Razorpay order' });
      throw Object.assign(new Error(`Order not found for Razorpay webhook: ${razorpayOrderId || internalOrderId || 'unknown'}`), {
        status: 404,
        code: 'ORDER_NOT_FOUND'
      });
    }

    if (order.provider !== 'razorpay') {
      await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'REJECTED', error: 'Non-Razorpay order rejected' });
      throw Object.assign(new Error('Webhook rejected for non-Razorpay order.'), {
        status: 400,
        code: 'UNSUPPORTED_ORDER_PROVIDER'
      });
    }

    const tx = await saasStore.getTransactionByOrder(order.orderId);

    if (eventType === 'payment.authorized') {
      if (order.status === PAYMENT_STATUS.SUCCESS) {
        await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'DUPLICATE' });
        return { received: true, duplicate: true, orderId: order.orderId, status: order.status };
      }
      assertValidPaymentTransition(order.status, PAYMENT_STATUS.PROCESSING);
      await saasStore.updateSubscriptionOrder(
        order.orderId,
        {
          status: PAYMENT_STATUS.PROCESSING,
          gatewayStatus: 'authorized',
          razorpayPaymentId
        },
        null,
        deliveryId
      );
      if (tx) {
        await saasStore.updatePaymentTransaction(
          tx.transactionId,
          {
            status: PAYMENT_STATUS.PROCESSING,
            gatewayStatus: 'authorized',
            razorpayOrderId: razorpayOrderId || order.razorpayOrderId,
            razorpayPaymentId,
            providerPaymentId: razorpayPaymentId
          },
          { status: PAYMENT_STATUS.PROCESSING, at: new Date().toISOString(), reason: 'Razorpay payment authorized (awaiting capture)' },
          deliveryId
        );
      }
      await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'PROCESSED' });
      return { received: true, orderId: order.orderId, status: PAYMENT_STATUS.PROCESSING };
    }

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      if (order.status === PAYMENT_STATUS.SUCCESS) {
        await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'DUPLICATE' });
        return { received: true, duplicate: true, orderId: order.orderId, status: order.status };
      }

      if (
        order.expiresAt &&
        new Date(order.expiresAt).getTime() <= Date.now() &&
        [PAYMENT_STATUS.CREATED, PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING].includes(order.status)
      ) {
        await saasStore.updateSubscriptionOrder(order.orderId, {
          status: PAYMENT_STATUS.EXPIRED,
          failureReason: 'Checkout session expired prior to payment capture webhook'
        });
        await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'REJECTED', error: 'Checkout session expired' });
        throw Object.assign(new Error('Checkout session has expired.'), {
          status: 409,
          code: 'CHECKOUT_EXPIRED',
          expose: true
        });
      }

      const effectivePaymentId = razorpayPaymentId || order.razorpayPaymentId;
      const paymentCheck = await provider.verifyPayment({
        order,
        payload: {
          razorpayOrderId: razorpayOrderId || order.razorpayOrderId,
          razorpayPaymentId: effectivePaymentId,
          gatewayPaymentEntity: paymentEntity || undefined
        },
        requireSignature: false
      });

      if (!paymentCheck.valid) {
        await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'REJECTED', error: paymentCheck.reason });
        throw Object.assign(new Error(`Webhook payment verification failed: ${paymentCheck.reason}`), {
          status: 400,
          code: 'PAYMENT_VALIDATION_FAILED'
        });
      }

      assertValidPaymentTransition(order.status, PAYMENT_STATUS.SUCCESS);

      const activation = await activateVerifiedPaymentForOrder({
        order,
        tx,
        paymentCheck,
        deliveryId,
        env,
        emailTransportOverride,
        reason: `Verified Razorpay webhook (${eventType})`
      });

      await saasStore.markWebhookEvent('razorpay', deliveryId, {
        status: activation.duplicate ? 'DUPLICATE' : 'PROCESSED'
      });
      return {
        received: true,
        duplicate: Boolean(activation.duplicate),
        orderId: order.orderId,
        status: PAYMENT_STATUS.SUCCESS,
        invoiceNumber: activation.invoice?.invoiceNumber
      };
    }

    if (eventType === 'payment.failed') {
      if ([PAYMENT_STATUS.SUCCESS, PAYMENT_STATUS.FAILED, PAYMENT_STATUS.REFUNDED].includes(order.status)) {
        await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'DUPLICATE' });
        return { received: true, duplicate: true, orderId: order.orderId, status: order.status };
      }
      const failReason = paymentEntity?.error_description || paymentEntity?.error_reason || 'Payment failed at Razorpay';
      assertValidPaymentTransition(order.status, PAYMENT_STATUS.FAILED);
      await saasStore.updateSubscriptionOrder(
        order.orderId,
        {
          status: PAYMENT_STATUS.FAILED,
          gatewayStatus: 'failed',
          razorpayPaymentId,
          failureReason: failReason
        },
        null,
        deliveryId
      );
      if (tx) {
        await saasStore.updatePaymentTransaction(
          tx.transactionId,
          {
            status: PAYMENT_STATUS.FAILED,
            gatewayStatus: 'failed',
            razorpayPaymentId,
            providerPaymentId: razorpayPaymentId,
            failureReason: failReason
          },
          { status: PAYMENT_STATUS.FAILED, at: new Date().toISOString(), reason: failReason },
          deliveryId
        );
      }
      await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'PROCESSED' });
      return { received: true, orderId: order.orderId, status: PAYMENT_STATUS.FAILED };
    }

    if (eventType === 'refund.created') {
      assertValidPaymentTransition(order.status, PAYMENT_STATUS.REFUND_PENDING);
      await saasStore.updateSubscriptionOrder(
        order.orderId,
        { status: PAYMENT_STATUS.REFUND_PENDING, gatewayStatus: 'refund_created' },
        null,
        deliveryId
      );
      if (tx) {
        await saasStore.updatePaymentTransaction(
          tx.transactionId,
          {
            status: PAYMENT_STATUS.REFUND_PENDING,
            gatewayStatus: 'refund_created',
            razorpayRefundId: refundEntity?.id || null
          },
          { status: PAYMENT_STATUS.REFUND_PENDING, at: new Date().toISOString(), reason: 'Refund initiated via Razorpay' },
          deliveryId
        );
      }
      await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'PROCESSED' });
      return { received: true, orderId: order.orderId, status: PAYMENT_STATUS.REFUND_PENDING };
    }

    if (eventType === 'refund.processed') {
      assertValidPaymentTransition(order.status, PAYMENT_STATUS.REFUNDED);
      const refundReason = refundEntity?.notes?.reason || 'Subscription refunded';
      const refundAmountMinor = Number(refundEntity?.amount || order.amountMinor);
      await saasStore.updateSubscriptionOrder(
        order.orderId,
        { status: PAYMENT_STATUS.REFUNDED, gatewayStatus: 'refunded' },
        null,
        deliveryId
      );
      if (tx) {
        await saasStore.updatePaymentTransaction(
          tx.transactionId,
          {
            status: PAYMENT_STATUS.REFUNDED,
            gatewayStatus: 'refunded',
            razorpayRefundId: refundEntity?.id || tx.razorpayRefundId || null,
            refundAmountMinor,
            refundReason
          },
          { status: PAYMENT_STATUS.REFUNDED, at: new Date().toISOString(), reason: refundReason },
          deliveryId
        );
      }

      await saasStore.upsertUserSubscription(order.accountId, {
        planId: 'free',
        tier: 'free',
        status: 'refunded',
        cancelAtPeriodEnd: false,
        cancelledAt: new Date()
      });

      const { account } = await mutateAccount(order.accountId, a => {
        a.state.subscription = {
          plan: 'free',
          status: 'refunded',
          interval: 'monthly',
          demo: false,
          provider: 'razorpay',
          id: order.orderId
        };
      });

      const cn = await issueCreditNoteForRefund({
        order,
        transaction: tx,
        account,
        reason: refundReason,
        env
      });

      await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'PROCESSED' });
      return {
        received: true,
        orderId: order.orderId,
        status: PAYMENT_STATUS.REFUNDED,
        creditNoteNumber: cn.invoice?.invoiceNumber
      };
    }

    // Acknowledge unrecognized non-failing informational events safely without state mutation
    await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'PROCESSED' });
    return { received: true, ignored: true, eventType, orderId: order.orderId, status: order.status };
  } catch (err) {
    await saasStore.markWebhookEvent('razorpay', deliveryId, { status: 'FAILED', error: err.message });
    throw err;
  }
}

export async function getAuthorizedOrder(
  orderIdOrRazorpayId,
  accountId,
  { syncGateway = false, env = process.env, sdkClient = null, emailTransportOverride = null } = {}
) {
  let order = await saasStore.getOrderByIdOrPaymentId(orderIdOrRazorpayId);
  if (!order || order.accountId !== accountId) {
    throw Object.assign(new Error('Order not found.'), { status: 404 });
  }
  let tx = await saasStore.getTransactionByOrder(order.orderId);

  if (
    [PAYMENT_STATUS.CREATED, PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING].includes(order.status) &&
    order.expiresAt &&
    new Date(order.expiresAt).getTime() <= Date.now()
  ) {
    order = (await saasStore.updateSubscriptionOrder(order.orderId, {
      status: PAYMENT_STATUS.EXPIRED,
      gatewayStatus: 'expired',
      failureReason: 'Checkout session expired'
    })) || order;
    if (tx) {
      tx = (await saasStore.updatePaymentTransaction(
        tx.transactionId,
        { status: PAYMENT_STATUS.EXPIRED, gatewayStatus: 'expired', failureReason: 'Checkout session expired' },
        { status: PAYMENT_STATUS.EXPIRED, at: new Date().toISOString(), reason: 'Checkout session expired' }
      )) || tx;
    }
  } else if (
    syncGateway &&
    order.provider === 'razorpay' &&
    order.razorpayOrderId &&
    [PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING].includes(order.status)
  ) {
    try {
      const billingCfg = getBillingConfig(env);
      if (billingCfg.razorpay.configured || sdkClient) {
        const provider = createRazorpayProvider(env, sdkClient);
        const remote = await provider.getPaymentStatus({ razorpayOrderId: order.razorpayOrderId });
        if (remote.status === 'SUCCESS' && remote.payment) {
          const paymentCheck = await provider.verifyPayment({
            order,
            payload: {
              razorpayOrderId: order.razorpayOrderId,
              razorpayPaymentId: remote.payment.id,
              gatewayPaymentEntity: remote.payment
            },
            requireSignature: false
          });
          if (paymentCheck.valid) {
            const activation = await activateVerifiedPaymentForOrder({
              order,
              tx,
              paymentCheck,
              env,
              emailTransportOverride,
              reason: 'Reconciled from authoritative Razorpay order status'
            });
            order = activation.order || order;
            tx = activation.transaction || tx;
          }
        } else if (remote.status === 'FAILED') {
          order = (await saasStore.updateSubscriptionOrder(order.orderId, {
            status: PAYMENT_STATUS.FAILED,
            gatewayStatus: remote.gatewayStatus || 'failed'
          })) || order;
          if (tx) {
            tx = (await saasStore.updatePaymentTransaction(
              tx.transactionId,
              { status: PAYMENT_STATUS.FAILED, gatewayStatus: remote.gatewayStatus || 'failed' },
              { status: PAYMENT_STATUS.FAILED, at: new Date().toISOString(), reason: 'Synced failed Razorpay payment status' }
            )) || tx;
          }
        }
      }
    } catch {
      // Non-fatal gateway reconciliation error; return authoritative stored order
    }
  }

  const invoice =
    (await saasStore.getInvoiceByOrderAndType(order.orderId, 'invoice')) ||
    (await saasStore.getInvoiceByOrderAndType(order.orderId, 'receipt'));
  return { order, transaction: tx, invoice };
}

export async function verifyAndReconcilePaymentStatus({
  paymentIdOrOrderId,
  accountId,
  env = process.env,
  sdkClient = null,
  emailTransportOverride = null
}) {
  return getAuthorizedOrder(paymentIdOrOrderId, accountId, {
    syncGateway: true,
    env,
    sdkClient,
    emailTransportOverride
  });
}

export async function cancelRazorpayOrder({ orderId, accountId }) {
  const order = await saasStore.getSubscriptionOrder(orderId);
  if (!order || order.accountId !== accountId) {
    throw Object.assign(new Error('Order not found.'), { status: 404 });
  }
  if (order.status === PAYMENT_STATUS.CANCELLED) {
    return { order, cancelled: true, alreadyCancelled: true };
  }
  if (![PAYMENT_STATUS.CREATED, PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING].includes(order.status)) {
    throw Object.assign(new Error(`Cannot cancel order in ${order.status} state.`), {
      status: 409,
      code: 'INVALID_STATE_TRANSITION',
      expose: true
    });
  }

  const updatedOrder = await saasStore.updateSubscriptionOrder(
    order.orderId,
    { status: PAYMENT_STATUS.CANCELLED },
    [PAYMENT_STATUS.CREATED, PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING]
  );
  const tx = await saasStore.getTransactionByOrder(order.orderId);
  if (tx) {
    await saasStore.updatePaymentTransaction(
      tx.transactionId,
      { status: PAYMENT_STATUS.CANCELLED, failureReason: 'Cancelled by user' },
      { status: PAYMENT_STATUS.CANCELLED, at: new Date().toISOString(), reason: 'Cancelled by user' }
    );
  }
  return { order: updatedOrder || order, cancelled: true };
}

export async function getAuthoritativeSubscription(accountId) {
  const account = await getAccount(accountId);
  if (!account) throw Object.assign(new Error('Account not found.'), { status: 401 });
  const [subscription, entitlements, orders] = await Promise.all([
    getSubscriptionStatus(account),
    buildEntitlementSummary(account),
    saasStore.listOrdersByAccount(accountId)
  ]);
  return {
    subscription,
    entitlements,
    recentOrders: orders.slice(0, 10)
  };
}

export async function cancelPaidSubscriptionService({ accountId, immediate = false }) {
  const sub = await saasStore.getUserSubscription(accountId);
  const account = await getAccount(accountId);
  if (!account) throw Object.assign(new Error('Account not found.'), { status: 401 });

  if (!sub || !['pro', 'pro_max'].includes(sub.tier)) {
    throw Object.assign(new Error('No active paid subscription to cancel.'), { status: 400 });
  }

  const now = new Date();
  if (immediate) {
    await saasStore.upsertUserSubscription(accountId, {
      planId: 'free',
      tier: 'free',
      status: 'cancelled',
      cancelAtPeriodEnd: false,
      cancelledAt: now
    });
    const { account: updated } = await mutateAccount(accountId, a => {
      a.state.subscription = { plan: 'free', status: 'cancelled', interval: 'monthly', demo: false };
    });
    return { account: updated, immediate: true };
  }

  await saasStore.upsertUserSubscription(accountId, {
    cancelAtPeriodEnd: true,
    cancelledAt: now
  });
  const { account: updated } = await mutateAccount(accountId, a => {
    a.state.subscription = {
      ...a.state.subscription,
      cancelAtPeriodEnd: true
    };
  });
  return { account: updated, immediate: false };
}

export default {
  getPlansCatalog,
  createRazorpayOrder,
  verifyRazorpayCheckoutPayment,
  processRazorpayWebhook,
  getAuthorizedOrder,
  verifyAndReconcilePaymentStatus,
  cancelRazorpayOrder,
  getAuthoritativeSubscription,
  cancelPaidSubscriptionService
};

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

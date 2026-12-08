import { findAccount, mutateAccount, getAccount, saasStore } from '../models/index.js';
import {
  fail,
  publicAccountWithEntitlements
} from '../middleware/authMiddleware.js';
import { getBillingConfig } from '../config/billingConfig.js';
import {
  getPlansCatalog,
  createRazorpayOrder,
  verifyRazorpayCheckoutPayment,
  processRazorpayWebhook,
  getAuthorizedOrder,
  cancelRazorpayOrder,
  getAuthoritativeSubscription,
  cancelPaidSubscriptionService
} from '../services/billingService.js';
import {
  listUserInvoices,
  getAuthorizedInvoice,
  getAuthorizedInvoicePdf
} from '../services/invoiceService.js';
import { resendInvoiceEmail } from '../services/emailDeliveryService.js';

export const getBillingPlans = async (req, res, next) => {
  try {
    const catalog = await getPlansCatalog();
    res.json(catalog);
  } catch (err) {
    next(err);
  }
};

export const handleWebhook = async (req, res, next, stripe) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).json({ error: 'Stripe webhook is not configured.' });
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).json({ error: 'Invalid webhook signature.' });
  }

  try {
    if (['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'].includes(event.type)) {
      const payload = event.data.object;
      const customerId = typeof payload.customer === 'string' ? payload.customer : payload.customer.id;
      const account = await findAccount('stripeCustomerId', customerId);
      if (account) {
        const sub = await stripe.subscriptions.retrieve(payload.id);
        const price = sub.items.data[0]?.price;
        const validPrice = [process.env.STRIPE_PRO_MONTHLY_PRICE_ID, process.env.STRIPE_PRO_YEARLY_PRICE_ID].filter(Boolean).includes(price?.id);
        const isActivePro = validPrice && ['active', 'trialing'].includes(sub.status);
        const periodEnd = sub.items.data[0]?.current_period_end
          ? new Date(sub.items.data[0].current_period_end * 1000)
          : null;

        await saasStore.upsertUserSubscription(account._id, {
          planId: isActivePro ? (price?.recurring?.interval === 'year' ? 'pro_yearly' : 'pro_monthly') : 'free',
          tier: isActivePro ? 'pro' : 'free',
          status: sub.status,
          interval: price?.recurring?.interval === 'year' ? 'yearly' : 'monthly',
          provider: 'stripe',
          providerSubscriptionId: sub.id,
          providerCustomerId: customerId,
          cancelAtPeriodEnd: sub.cancel_at_period_end,
          currentPeriodEnd: periodEnd
        });

        await mutateAccount(account._id, a => {
          a.state.subscription = {
            plan: isActivePro ? 'pro' : 'free',
            status: sub.status,
            interval: price?.recurring?.interval === 'year' ? 'yearly' : 'monthly',
            demo: false,
            provider: 'stripe',
            id: sub.id,
            cancelAtPeriodEnd: sub.cancel_at_period_end,
            currentPeriodEnd: sub.items.data[0]?.current_period_end || null
          };
        });
      }
    }
    res.json({ received: true });
  } catch (error) {
    next(error);
  }
};

function formatRazorpayOrderResponse(result) {
  const amountInPaise = result.order.amountInPaise ?? result.order.amountMinor;
  const amountInRupees = result.order.amountInRupees ?? Number((amountInPaise / 100).toFixed(2));
  return {
    provider: 'razorpay',
    mode: result.session.mode,
    keyId: result.session.keyId,
    orderId: result.order.orderId,
    razorpayOrderId: result.order.razorpayOrderId,
    status: result.order.status,
    amountInRupees,
    amountInPaise,
    amountMinor: amountInPaise,
    amount: amountInPaise,
    currency: result.order.currency,
    planId: result.order.planId,
    tier: result.order.tier,
    interval: result.order.interval,
    planName: result.session.planName,
    prefill: result.session.prefill,
    reused: Boolean(result.reused)
  };
}

/**
 * POST /api/payments/create-order
 */
export const createRazorpayOrderController = async (req, res, next) => {
  try {
    const account = await getAccount(req.accountId);
    if (!account) fail('Account not found.', 401);

    const clientAmount =
      req.body?.amount ??
      req.body?.amountInRupees ??
      req.body?.amountInPaise ??
      req.body?.amountMinor ??
      req.body?.price;

    const result = await createRazorpayOrder({
      account,
      planId: req.body?.planId || null,
      plan: req.body?.plan || null,
      tier: req.body?.tier || null,
      interval: req.body?.interval || 'monthly',
      workspaceId: req.body?.workspaceId || null,
      billingDetails: req.body?.billingDetails || {},
      idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey || null,
      clientAmount,
      clientCurrency: req.body?.currency
    });

    return res.status(result.reused ? 200 : 201).json(formatRazorpayOrderResponse(result));
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/payments/verify
 */
export const verifyRazorpayPaymentController = async (req, res, next) => {
  try {
    const {
      orderId = null,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature
    } = req.body || {};

    const data = await verifyRazorpayCheckoutPayment({
      accountId: req.accountId,
      orderId,
      razorpayOrderId: razorpay_order_id || razorpayOrderId,
      razorpayPaymentId: razorpay_payment_id || razorpayPaymentId,
      razorpaySignature: razorpay_signature || razorpaySignature
    });

    const refreshedAccount = data.account || (await getAccount(req.accountId));
    return res.json({
      verified: true,
      duplicate: Boolean(data.duplicate),
      order: data.order,
      transaction: data.transaction,
      invoice: data.invoice,
      emailDelivery: data.emailDelivery || null,
      account: await publicAccountWithEntitlements(refreshedAccount)
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/payments/webhook
 */
export const handleRazorpayWebhook = async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body)) {
      return res.status(400).json({ error: 'Raw JSON request body is required for webhook verification.', code: 'INVALID_WEBHOOK_BODY' });
    }
    const result = await processRazorpayWebhook({
      rawBody: req.body,
      headers: req.headers
    });
    res.status(200).json(result);
  } catch (error) {
    if (error.status && error.status < 500) {
      return res.status(error.status).json({ error: error.message, code: error.code || 'WEBHOOK_ERROR' });
    }
    next(error);
  }
};

/**
 * GET /api/payments/status/:orderId
 */
export const getRazorpayPaymentStatus = async (req, res, next) => {
  try {
    const syncGateway = req.query?.sync !== '0' && req.query?.sync !== 'false';
    const data = await getAuthorizedOrder(req.params.orderId, req.accountId, { syncGateway });
    res.json({
      orderId: data.order.orderId,
      razorpayOrderId: data.order.razorpayOrderId || data.order.providerSessionId,
      provider: data.order.provider,
      paymentStatus: data.order.status,
      gatewayStatus: data.order.gatewayStatus || data.order.status,
      currency: data.order.currency,
      amountMinor: data.order.amountMinor,
      paidAt: data.order.paidAt || null,
      subscriptionActive: data.order.status === 'SUCCESS',
      order: data.order,
      transaction: data.transaction,
      invoice: data.invoice
    });
  } catch (err) {
    next(err);
  }
};

export const createCheckoutSession = async (req, res, stripe, demoBilling) => {
  const billingCfg = getBillingConfig();
  const requestedProvider = req.body?.provider;

  if (requestedProvider === 'payport') {
    fail('PayPort payment gateway has been retired. Use Razorpay checkout instead.', 410);
  }

  if (requestedProvider === 'razorpay' || (billingCfg.razorpay.configured && requestedProvider !== 'demo')) {
    const account = await getAccount(req.accountId);
    if (!account) fail('Account not found.', 401);
    const result = await createRazorpayOrder({
      account,
      planId: req.body?.planId || null,
      plan: req.body?.plan || null,
      tier: req.body?.tier || null,
      interval: req.body?.interval || 'monthly',
      workspaceId: req.body?.workspaceId || null,
      billingDetails: req.body?.billingDetails || {},
      idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey || null
    });
    return res.status(result.reused ? 200 : 201).json(formatRazorpayOrderResponse(result));
  }

  const interval = req.body.interval || (req.body.planId?.endsWith('_yearly') ? 'yearly' : req.body.planId ? 'monthly' : undefined);
  if (!['monthly', 'yearly'].includes(interval)) {
    fail('Choose monthly or yearly billing.');
  }

  if (demoBilling) {
    if (req.body.confirmDemo !== true) {
      fail('Confirm that this is a demo subscription. No payment is collected.');
    }
    const { account } = await mutateAccount(req.accountId, a => {
      a.state.subscription = { plan: 'pro', status: 'active', interval, demo: true, provider: 'demo' };
    });
    await saasStore.upsertUserSubscription(req.accountId, {
      planId: interval === 'yearly' ? 'pro_yearly' : 'pro_monthly',
      tier: 'pro',
      status: 'active',
      interval,
      provider: 'demo',
      cancelAtPeriodEnd: false,
      currentPeriodStart: new Date(),
      currentPeriodEnd: null
    });
    return res.json({
      account: await publicAccountWithEntitlements(account, stripe, demoBilling),
      demo: true
    });
  }

  fail('Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in .env to enable checkout.', 503);
};

export const getOrderStatus = async (req, res, next) => {
  try {
    const syncGateway = req.query?.sync === '1' || req.query?.sync === 'true';
    const data = await getAuthorizedOrder(req.params.orderId, req.accountId, { syncGateway });
    res.json(data);
  } catch (err) {
    next(err);
  }
};

export const cancelOrder = async (req, res, next) => {
  try {
    const result = await cancelRazorpayOrder({
      orderId: req.params.orderId,
      accountId: req.accountId
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
};

export const getCurrentSubscription = async (req, res, next) => {
  try {
    const result = await getAuthoritativeSubscription(req.accountId);
    res.json(result);
  } catch (err) {
    next(err);
  }
};

export const cancelPaidSubscription = async (req, res, next, stripe = null, demoBilling = false) => {
  try {
    const result = await cancelPaidSubscriptionService({
      accountId: req.accountId,
      immediate: Boolean(req.body?.immediate)
    });
    res.json({
      immediate: result.immediate,
      account: await publicAccountWithEntitlements(result.account, stripe, demoBilling)
    });
  } catch (err) {
    next(err);
  }
};

export const getInvoices = async (req, res, next) => {
  try {
    const invoices = await listUserInvoices(req.accountId);
    res.json({ invoices });
  } catch (err) {
    next(err);
  }
};

export const getInvoiceDetail = async (req, res, next) => {
  try {
    const invoice = await getAuthorizedInvoice(req.params.invoiceNumber, req.accountId);
    res.json({ invoice });
  } catch (err) {
    next(err);
  }
};

export const downloadInvoicePdf = async (req, res, next) => {
  try {
    const { invoice, buffer } = await getAuthorizedInvoicePdf(req.params.invoiceNumber, req.accountId);
    const safeFilename = `${invoice.invoiceNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buffer);
  } catch (err) {
    next(err);
  }
};

export const resendInvoice = async (req, res, next) => {
  try {
    const result = await resendInvoiceEmail({
      invoiceNumber: req.params.invoiceNumber,
      accountId: req.accountId
    });
    res.json({
      sent: result.sent,
      invoiceNumber: result.invoiceNumber,
      recipient: result.recipient,
      deliveryStatus: result.deliveryStatus,
      emailSentAt: result.emailSentAt,
      mode: result.mode,
      error: result.error
    });
  } catch (err) {
    next(err);
  }
};

export const createPortalSession = async (req, res, stripe, appUrl) => {
  const account = await getAccount(req.accountId);
  if (!account) fail('Account not found.', 401);
  if (!stripe || !account.stripeCustomerId) fail('Billing portal is not available for Razorpay subscriptions; cancel or manage directly in Plans & billing.', 400);
  const session = await stripe.billingPortal.sessions.create({
    customer: account.stripeCustomerId,
    return_url: `${appUrl}/#subscription`
  });
  res.json({ url: session.url });
};

export const cancelDemoSubscription = async (req, res, stripe, demoBilling) => {
  const { account } = await mutateAccount(req.accountId, a => {
    if (!a.state.subscription.demo) fail('Use Plans & billing to manage a paid subscription.');
    a.state.subscription = { plan: 'free', status: 'inactive', interval: 'monthly', demo: false, provider: 'none' };
  });
  await saasStore.upsertUserSubscription(req.accountId, {
    planId: 'free',
    tier: 'free',
    status: 'inactive',
    provider: 'none',
    cancelAtPeriodEnd: false
  });
  res.json(await publicAccountWithEntitlements(account, stripe, demoBilling));
};

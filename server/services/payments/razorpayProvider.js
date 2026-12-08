import crypto from 'node:crypto';
import Razorpay from 'razorpay';
import { PaymentProvider, PAYMENT_STATUS } from './paymentProvider.js';

function timingSafeEqualHex(expectedHex, actualHex) {
  if (typeof expectedHex !== 'string' || typeof actualHex !== 'string') return false;
  const normalizedExpected = expectedHex.trim().toLowerCase();
  const normalizedActual = actualHex.trim().toLowerCase();
  if (!normalizedExpected || !normalizedActual) return false;
  const bufExpected = Buffer.from(normalizedExpected, 'utf8');
  const bufActual = Buffer.from(normalizedActual, 'utf8');
  if (bufExpected.length !== bufActual.length) return false;
  return crypto.timingSafeEqual(bufExpected, bufActual);
}

/**
 * Official Razorpay Payment Gateway Adapter
 * Uses official `razorpay` Node.js SDK for order creation, payment verification,
 * status reconciliation, and refunds, plus timing-safe HMAC-SHA256 verification.
 */
export class RazorpayProvider extends PaymentProvider {
  constructor({ config, sdkClient = null } = {}) {
    super('razorpay');
    this.config = config;
    this.sdkClient = sdkClient;
  }

  getClient() {
    if (this.sdkClient) return this.sdkClient;
    if (!this.config?.keyId || !this.config?.keySecret) {
      throw Object.assign(new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be configured.'), {
        status: 503,
        code: 'RAZORPAY_NOT_CONFIGURED',
        expose: true
      });
    }
    this.sdkClient = new Razorpay({
      key_id: this.config.keyId,
      key_secret: this.config.keySecret
    });
    return this.sdkClient;
  }

  async createCheckoutSession({ order, customer = {} }) {
    if (String(order.currency || '').toUpperCase() !== 'INR') {
      throw Object.assign(
        new Error('Razorpay checkout requires INR currency and integer paise amounts.'),
        { status: 400, code: 'RAZORPAY_CURRENCY_UNSUPPORTED', expose: true }
      );
    }

    const amountPaise = Math.round(Number(order.amountInPaise ?? order.amountMinor));
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw Object.assign(new Error('Invalid order amount for Razorpay order creation.'), {
        status: 400,
        code: 'RAZORPAY_INVALID_AMOUNT',
        expose: true
      });
    }
    if (order.amountInRupees !== undefined && order.amountInRupees !== null) {
      const expectedPaise = Math.round(Number(order.amountInRupees) * 100);
      if (expectedPaise !== amountPaise) {
        throw Object.assign(new Error('Order rupees and paise amounts are inconsistent.'), {
          status: 400,
          code: 'RAZORPAY_AMOUNT_MISMATCH',
          expose: true
        });
      }
    }

    const client = this.getClient();
    const receipt = String(order.orderId).slice(0, 40);
    let rzpOrder;
    try {
      rzpOrder = await client.orders.create({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          internalOrderId: String(order.orderId),
          accountId: String(order.accountId),
          planId: String(order.planId),
          tier: String(order.tier),
          interval: String(order.interval),
          amountInRupees: String(order.amountInRupees ?? (amountPaise / 100)),
          customerEmail: String(customer.email || '').slice(0, 120)
        }
      });
    } catch (err) {
      const gatewayMsg = err?.error?.description || err?.message || 'Razorpay order creation failed.';
      throw Object.assign(new Error(gatewayMsg), {
        status: err?.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? 400 : 502,
        code: 'RAZORPAY_ORDER_FAILED',
        expose: true
      });
    }

    if (!rzpOrder?.id) {
      throw Object.assign(new Error('Razorpay did not return a valid order ID.'), {
        status: 502,
        code: 'RAZORPAY_ORDER_FAILED',
        expose: true
      });
    }

    if (Number(rzpOrder.amount) !== amountPaise || String(rzpOrder.currency || 'INR').toUpperCase() !== 'INR') {
      throw Object.assign(new Error('Razorpay order amount or currency mismatch.'), {
        status: 502,
        code: 'RAZORPAY_ORDER_MISMATCH',
        expose: true
      });
    }

    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    return {
      provider: 'razorpay',
      mode: this.config.mode,
      keyId: this.config.keyId,
      razorpayOrderId: rzpOrder.id,
      providerSessionId: rzpOrder.id,
      receipt: rzpOrder.receipt || receipt,
      amountMinor: Number(rzpOrder.amount ?? amountPaise),
      currency: String(rzpOrder.currency || 'INR').toUpperCase(),
      status: PAYMENT_STATUS.PENDING,
      gatewayStatus: rzpOrder.status || 'created',
      gatewayMetadata: {
        razorpayOrderId: rzpOrder.id,
        receipt: rzpOrder.receipt || receipt,
        attempts: rzpOrder.attempts ?? 0
      },
      expiresAt
    };
  }

  /**
   * Verifies Razorpay Checkout signature:
   * HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, key_secret) === razorpay_signature
   */
  verifyCheckoutSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
    if (!this.config?.keySecret) {
      return { valid: false, reason: 'RAZORPAY_KEY_SECRET is not configured' };
    }
    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return { valid: false, reason: 'Missing Razorpay payment verification parameters' };
    }
    const payload = `${razorpayOrderId}|${razorpayPaymentId}`;
    const expected = crypto.createHmac('sha256', this.config.keySecret).update(payload).digest('hex');
    if (!timingSafeEqualHex(expected, razorpaySignature)) {
      return { valid: false, reason: 'Invalid Razorpay payment signature' };
    }
    return { valid: true };
  }

  /**
   * Authoritatively fetches and validates a Razorpay payment against expected order/amount/currency.
   * Captures authorized payments if needed before confirming capture.
   */
  async verifyPayment({ order, payload = {}, requireSignature = false }) {
    const razorpayOrderId = payload.razorpayOrderId || payload.razorpay_order_id || payload.order_id || order.razorpayOrderId || order.providerSessionId;
    const razorpayPaymentId = payload.razorpayPaymentId || payload.razorpay_payment_id || payload.paymentId || payload.id;
    const razorpaySignature = payload.razorpaySignature || payload.razorpay_signature;

    if (requireSignature) {
      const sigCheck = this.verifyCheckoutSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature });
      if (!sigCheck.valid) return sigCheck;
    }

    if (!razorpayOrderId || razorpayOrderId !== (order.razorpayOrderId || order.providerSessionId)) {
      return { valid: false, reason: 'Razorpay order ID mismatch' };
    }
    if (!razorpayPaymentId) {
      return { valid: false, reason: 'Missing Razorpay payment ID' };
    }

    let remotePayment = payload.gatewayPaymentEntity || null;
    if (!remotePayment) {

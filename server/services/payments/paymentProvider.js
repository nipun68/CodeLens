/**
 * Payment Provider Abstraction & Auditable Payment State Machine
 */

export const PAYMENT_STATUS = Object.freeze({
  CREATED: 'CREATED',
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
  REFUND_PENDING: 'REFUND_PENDING',
  REFUNDED: 'REFUNDED',
  DISPUTED: 'DISPUTED'
});

export const VALID_PAYMENT_TRANSITIONS = Object.freeze({
  [PAYMENT_STATUS.CREATED]: [
    PAYMENT_STATUS.PENDING,
    PAYMENT_STATUS.PROCESSING,
    PAYMENT_STATUS.SUCCESS,
    PAYMENT_STATUS.FAILED,
    PAYMENT_STATUS.EXPIRED,
    PAYMENT_STATUS.CANCELLED
  ],
  [PAYMENT_STATUS.PENDING]: [
    PAYMENT_STATUS.PROCESSING,
    PAYMENT_STATUS.SUCCESS,
    PAYMENT_STATUS.FAILED,
    PAYMENT_STATUS.EXPIRED,
    PAYMENT_STATUS.CANCELLED
  ],
  [PAYMENT_STATUS.PROCESSING]: [
    PAYMENT_STATUS.SUCCESS,
    PAYMENT_STATUS.FAILED,
    PAYMENT_STATUS.EXPIRED,
    PAYMENT_STATUS.CANCELLED
  ],
  [PAYMENT_STATUS.SUCCESS]: [
    PAYMENT_STATUS.REFUND_PENDING,
    PAYMENT_STATUS.REFUNDED,
    PAYMENT_STATUS.DISPUTED
  ],
  [PAYMENT_STATUS.REFUND_PENDING]: [
    PAYMENT_STATUS.REFUNDED,
    PAYMENT_STATUS.DISPUTED,
    PAYMENT_STATUS.SUCCESS
  ],
  [PAYMENT_STATUS.DISPUTED]: [
    PAYMENT_STATUS.REFUNDED,
    PAYMENT_STATUS.SUCCESS
  ],
  [PAYMENT_STATUS.FAILED]: [],
  [PAYMENT_STATUS.EXPIRED]: [],
  [PAYMENT_STATUS.CANCELLED]: [],
  [PAYMENT_STATUS.REFUNDED]: []
});

export function isValidPaymentTransition(fromStatus, toStatus) {
  if (fromStatus === toStatus) return true;
  const allowed = VALID_PAYMENT_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

export function assertValidPaymentTransition(fromStatus, toStatus) {
  if (!isValidPaymentTransition(fromStatus, toStatus)) {
    const err = new Error(`Illegal payment state transition from ${fromStatus} to ${toStatus}.`);
    err.status = 409;
    err.code = 'INVALID_STATE_TRANSITION';
    throw err;
  }
}

export class PaymentProvider {
  constructor(name) {
    this.name = name;
  }

  async createCheckoutSession() {
    throw new Error(`${this.name}: createCheckoutSession() not implemented`);
  }

  async verifyPayment() {
    throw new Error(`${this.name}: verifyPayment() not implemented`);
  }

  verifyWebhook() {
    throw new Error(`${this.name}: verifyWebhook() not implemented`);
  }

  async getPaymentStatus() {
    throw new Error(`${this.name}: getPaymentStatus() not implemented`);
  }

  async handleRefund() {
    throw new Error(`${this.name}: handleRefund() not implemented`);
  }

  async handleCancellation() {
    throw new Error(`${this.name}: handleCancellation() not implemented`);
  }
}

export default PaymentProvider;

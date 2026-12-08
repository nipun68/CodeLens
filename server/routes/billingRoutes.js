import { Router } from 'express';
import express from 'express';
import {
  getBillingPlans,
  handleWebhook,
  createRazorpayOrderController,
  verifyRazorpayPaymentController,
  getRazorpayPaymentStatus,
  createCheckoutSession,
  getOrderStatus,
  cancelOrder,
  getCurrentSubscription,
  cancelPaidSubscription,
  getInvoices,
  getInvoiceDetail,
  downloadInvoicePdf,
  resendInvoice,
  createPortalSession,
  cancelDemoSubscription
} from '../controllers/billingController.js';
import { requireAuth, checkoutLimiter, webhookLimiter } from '../middleware/index.js';

export const createBillingRouter = ({
  stripe = null,
  demoBilling = true,
  appUrl = process.env.FRONTEND_URL || process.env.APP_URL || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:5173')
}) => {
  const router = Router();

  router.get('/billing/plans', getBillingPlans);

  // Legacy webhook stub kept for compatibility (returns 503 if unconfigured)
  router.post('/billing/webhook', webhookLimiter, express.raw({ type: 'application/json', limit: '64kb' }), (req, res, next) => {
    return handleWebhook(req, res, next, stripe);
  });

  // Razorpay Payment Gateway Endpoints
  router.post('/payments/create-order', requireAuth, checkoutLimiter, createRazorpayOrderController);
  router.post('/payments/verify', requireAuth, checkoutLimiter, verifyRazorpayPaymentController);
  router.get('/payments/status/:orderId', requireAuth, getRazorpayPaymentStatus);

  router.post('/billing/checkout', requireAuth, checkoutLimiter, (req, res) => {
    return createCheckoutSession(req, res, stripe, demoBilling, appUrl);
  });

  router.get('/billing/subscription', requireAuth, getCurrentSubscription);
  router.get('/billing/orders/:orderId', requireAuth, getOrderStatus);
  router.post('/billing/orders/:orderId/cancel', requireAuth, cancelOrder);
  router.post('/billing/cancel', requireAuth, (req, res, next) => cancelPaidSubscription(req, res, next, stripe, demoBilling));

  // Invoices, PDF Downloads & Email Resend (owner-authorized)
  router.get('/billing/invoices', requireAuth, getInvoices);
  router.get('/billing/invoices/:invoiceNumber', requireAuth, getInvoiceDetail);
  router.get('/billing/invoices/:invoiceNumber/pdf', requireAuth, downloadInvoicePdf);
  router.post('/billing/invoices/:invoiceNumber/resend', requireAuth, checkoutLimiter, resendInvoice);

  router.post('/billing/portal', requireAuth, (req, res) => {
    return createPortalSession(req, res, stripe, appUrl);
  });

  router.post('/billing/cancel-demo', requireAuth, (req, res) => {
    return cancelDemoSubscription(req, res, stripe, demoBilling);
  });

  return router;
};

export default createBillingRouter;

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { connectStore, createAccount, saasStore } from '../server/models/index.js';
import {
  computeTaxBreakdown,
  issueInvoiceForVerifiedPayment,
  issueCreditNoteForRefund,
  getAuthorizedInvoicePdf
} from '../server/services/invoiceService.js';
import {
  buildInvoiceEmailContent,
  sendInvoiceConfirmationEmail,
  resendInvoiceEmail,
  retryPendingInvoiceEmails
} from '../server/services/emailDeliveryService.js';
import { renderInvoicePdfBuffer } from '../server/services/pdfInvoiceService.js';
import { createBillingRouter } from '../server/routes/billingRoutes.js';
import { secret as authSecret, extractSession } from '../server/middleware/authMiddleware.js';

function countPdfPages(pdfBuffer) {
  const raw = pdfBuffer.toString('latin1');
  const matches = raw.match(/\/Type\s*\/Page(?![A-Za-z0-9])/g) || [];
  return matches.length;
}

function extractPdfText(pdfBuffer) {
  const raw = pdfBuffer.toString('latin1');
  const parts = [];
  let cursor = 0;
  while (cursor < raw.length) {
    const startIdx = raw.indexOf('stream\n', cursor);
    if (startIdx === -1) break;
    const dataStart = startIdx + 7;
    const endIdx = raw.indexOf('\nendstream', dataStart);
    if (endIdx === -1) break;
    const chunk = pdfBuffer.subarray(dataStart, endIdx);
    try {
      parts.push(inflateSync(chunk).toString('latin1'));
    } catch {
      parts.push(chunk.toString('latin1'));
    }
    cursor = endIdx + 10;
  }
  const combined = parts.join('\n');
  // Reconstruct PDF text lines respecting TJ kerning arrays ([<hex> -15 <hex>] TJ)
  const lines = [];
  for (const m of combined.matchAll(/\[([^\]]+)\]\s*TJ|\(([^()]*)\)\s*Tj|<([0-9a-fA-F]+)>\s*Tj/g)) {
    if (m[1]) {
      let piece = '';
      for (const h of m[1].matchAll(/<([0-9a-fA-F]+)>|\(([^()]*)\)/g)) {
        if (h[1] && h[1].length % 2 === 0) piece += Buffer.from(h[1], 'hex').toString('latin1');
        else if (h[2]) piece += h[2].replace(/\\([()\\])/g, '$1');
      }
      if (piece) lines.push(piece);
    } else if (m[2]) {
      lines.push(m[2].replace(/\\([()\\])/g, '$1'));
    } else if (m[3] && m[3].length % 2 === 0) {
      lines.push(Buffer.from(m[3], 'hex').toString('latin1'));
    }
  }
  return lines.join(' ').replace(/\s+/g, ' ');
}

test('Invoices, Tax Breakdown, Historical Immutability, PDF Generation & Email Retry', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-invoice-test-'));
  const prevEnv = { ...process.env };
  process.env.MONGODB_URI = '';
  process.env.DATA_FILE = path.join(dir, 'state.json');
  process.env.INVOICE_STORAGE_DIR = path.join(dir, 'invoices');

  t.after(async () => {
    Object.assign(process.env, prevEnv);
    await rm(dir, { recursive: true, force: true });
  });

  await connectStore();

  // 1. Non-GST seller defaults to Payment Receipt with 0 tax (never invents GSTIN)
  const nonGst = computeTaxBreakdown({
    totalMinor: 49900,
    sellerConfig: { isGstTaxInvoiceEligible: false, businessGstin: '', taxRatePercent: 0 },
    currency: 'INR'
  });
  assert.equal(nonGst.documentType, 'receipt');
  assert.equal(nonGst.taxApplied, false);
  assert.equal(nonGst.totalTaxMinor, 0);
  assert.equal(nonGst.subtotalMinor, 49900);

  // 2. GST-registered seller splits Intrastate (CGST+SGST) vs Interstate (IGST) cleanly
  const intra = computeTaxBreakdown({
    totalMinor: 118000,
    sellerConfig: { isGstTaxInvoiceEligible: true, businessGstin: '27TESTGSTIN0001Z5', taxRatePercent: 18, businessState: 'Maharashtra', taxSacCode: '998314' },
    buyerDetails: { state: 'Maharashtra' },
    currency: 'INR'
  });
  assert.equal(intra.documentType, 'invoice');
  assert.equal(intra.regime, 'CGST_SGST');
  assert.equal(intra.subtotalMinor, 100000);
  assert.equal(intra.cgstMinor, 9000);
  assert.equal(intra.sgstMinor, 9000);
  assert.equal(intra.subtotalMinor + intra.totalTaxMinor, 118000);

  const inter = computeTaxBreakdown({
    totalMinor: 118000,
    sellerConfig: { isGstTaxInvoiceEligible: true, businessGstin: '27TESTGSTIN0001Z5', taxRatePercent: 18, businessState: 'Maharashtra', taxSacCode: '998314' },
    buyerDetails: { state: 'Karnataka' },
    currency: 'INR'
  });
  assert.equal(inter.regime, 'IGST');
  assert.equal(inter.igstMinor, 18000);

  // 3. Issue invoice & verify duplicate calls are idempotent and snapshot stays immutable
  const userA = await createAccount({ email: 'inv-a@example.com' });
  const userB = await createAccount({ email: 'inv-b@example.com' });

  const order = {
    orderId: 'CL-ORD-INV-1',
    accountId: userA._id,
    planId: 'pro_monthly',
    interval: 'monthly',
    amountMinor: 49900,
    currency: 'INR',
    providerSessionId: 'pp_1',
    planSnapshot: { name: 'CodeLens Pro (Monthly)', version: '2026.1' },
    billingDetails: { name: 'Alice Invoice', email: 'inv-a@example.com', state: 'Delhi' }
  };
  const tx = { transactionId: 'tx-1', providerPaymentId: 'pp_1', providerReference: 'UTR99887766' };

  const issued1 = await issueInvoiceForVerifiedPayment({
    order,
    transaction: tx,
    account: userA,
    periodStart: new Date('2026-11-01T00:00:00Z'),
    periodEnd: new Date('2026-12-01T00:00:00Z'),
    env: { ...process.env, BUSINESS_NAME: 'CodeLens Original', INVOICE_STORAGE_DIR: path.join(dir, 'invoices') }
  });
  assert.equal(issued1.created, true);

  // Duplicate issuance returns same invoice
  const issuedDup = await issueInvoiceForVerifiedPayment({
    order,
    transaction: tx,
    account: userA,
    periodStart: new Date(),
    periodEnd: new Date(),
    env: { ...process.env, BUSINESS_NAME: 'CodeLens Changed', INVOICE_STORAGE_DIR: path.join(dir, 'invoices') }
  });
  assert.equal(issuedDup.created, false);
  assert.equal(issuedDup.invoice.invoiceNumber, issued1.invoice.invoiceNumber);
  assert.equal(issuedDup.invoice.sellerSnapshot.businessName, 'CodeLens Original');

  // 4. Ownership enforcement on PDF download
  const { buffer } = await getAuthorizedInvoicePdf(issued1.invoice.invoiceNumber, userA._id, process.env);
  assert.equal(buffer.subarray(0, 5).toString('utf8'), '%PDF-');
  await assert.rejects(
    () => getAuthorizedInvoicePdf(issued1.invoice.invoiceNumber, userB._id, process.env),
    err => err.status === 404
  );

  // 5. Email delivery failure -> retryable log -> retry succeeds on second attempt
  let failOnce = true;
  const mockTransport = {
    async sendMail() {
      if (failOnce) {
        failOnce = false;
        throw new Error('Temporary SMTP 421');
      }
      return { messageId: 'smtp-msg-retry-ok' };
    }
  };

  const firstAttempt = await sendInvoiceConfirmationEmail({
    account: userA,
    invoice: issued1.invoice,
    transportOverride: mockTransport,
    env: process.env
  });
  assert.equal(firstAttempt.sent, false);
  assert.equal(firstAttempt.log.status, 'retrying');

  // Make nextRetryAt due now and trigger retry
  await saasStore.updateEmailDeliveryLog(firstAttempt.log.logId, { nextRetryAt: new Date(Date.now() - 1000) });
  const retries = await retryPendingInvoiceEmails({ transportOverride: mockTransport, env: process.env });
  assert.equal(retries.length, 1);
  assert.equal(retries[0].status, 'sent');
  assert.equal(retries[0].attempt, 2);

  // 6. Credit note preserves original historical snapshot amounts
  const cn = await issueCreditNoteForRefund({ order, transaction: tx, account: userA, reason: 'User cancelled', env: process.env });
  assert.equal(cn.created, true);
  assert.equal(cn.invoice.type, 'credit_note');
  assert.equal(cn.invoice.totalMinor, -49900);
  const originalReloaded = await saasStore.getInvoiceByNumber(issued1.invoice.invoiceNumber);
  assert.equal(originalReloaded.totalMinor, 49900);
  assert.equal(originalReloaded.status, 'REFUNDED');
});

test('One-Page A4 PDF Rendering, Discounts, Tax Modes, International Buyers, Email Resend & Ownership HTTP Routes', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-invoice-v2-'));
  const prevEnv = { ...process.env };
  process.env.MONGODB_URI = '';
  process.env.DATA_FILE = path.join(dir, 'state.json');
  process.env.INVOICE_STORAGE_DIR = path.join(dir, 'invoices');

  t.after(async () => {
    Object.assign(process.env, prevEnv);
    await rm(dir, { recursive: true, force: true });
  });

  await connectStore();

  // A. Exclusive tax mode + discount before tax + cess invariant check
  const exclusiveGst = computeTaxBreakdown({
    totalMinor: 19900,
    baseSubtotalMinor: 20000,
    discountMinor: 5000, // taxable = 15000
    sellerConfig: {
      isGstTaxInvoiceEligible: true,
      businessGstin: '27TESTGSTIN0001Z5',
      taxRatePercent: 18,
      taxCessPercent: 1,
      taxMode: 'exclusive',
      businessState: 'Maharashtra',
      businessCountry: 'IN',
      taxSacCode: '998314'
    },
    buyerDetails: { state: 'Maharashtra', country: 'IN' },
    currency: 'INR'
  });
  assert.equal(exclusiveGst.taxableMinor, 15000);
  assert.equal(exclusiveGst.discountMinor, 5000);
  assert.equal(exclusiveGst.cgstMinor, 1350);
  assert.equal(exclusiveGst.sgstMinor, 1350);
  assert.equal(exclusiveGst.cessMinor, 150);
  assert.equal(exclusiveGst.totalTaxMinor, 2850);
  assert.equal(exclusiveGst.taxableMinor + exclusiveGst.totalTaxMinor, exclusiveGst.totalMinor);
  assert.equal(exclusiveGst.totalMinor, 17850);

  // B. International non-India customer receives zero-rated / no Indian GST
  const intlBuyer = computeTaxBreakdown({
    totalMinor: 49900,
    sellerConfig: {
      isGstTaxInvoiceEligible: true,
      businessGstin: '27TESTGSTIN0001Z5',
      taxRatePercent: 18,
      businessState: 'Maharashtra',
      businessCountry: 'IN',
      taxSacCode: '998314'
    },
    buyerDetails: { country: 'US', state: 'California' },
    currency: 'USD'
  });
  assert.equal(intlBuyer.taxApplied, false);
  assert.equal(intlBuyer.regime, 'EXPORT_ZERO_RATED');
  assert.equal(intlBuyer.totalTaxMinor, 0);
  assert.equal(intlBuyer.totalMinor, 49900);

  // C. PDF renders on STRICTLY 1 A4 page even with long customer name, address, GST, Razorpay IDs, and discount
  const gstEnv = {
    ...process.env,
    NODE_ENV: 'production',
    BUSINESS_NAME: 'CodeLens',
    BUSINESS_LEGAL_NAME: 'CodeLens Technologies Private Limited',
    BUSINESS_ADDRESS: '910 Innovation Towers, Bandra Kurla Complex, Mumbai 400051',
    BUSINESS_STATE: 'Maharashtra',
    BUSINESS_STATE_CODE: '27',
    BUSINESS_COUNTRY: 'IN',
    BUSINESS_GSTIN: '27TESTGSTIN0001Z5',
    TAX_ENABLED: 'true',
    TAX_RATE_PERCENT: '18',
    TAX_MODE: 'inclusive',
    TAX_SAC_CODE: '998314',
    BUSINESS_WEBSITE: 'https://codelens.app',
    FRONTEND_URL: 'https://codelens.app',
    BUSINESS_SUPPORT_EMAIL: 'codelens044@gmail.com',
    INVOICE_STORAGE_DIR: path.join(dir, 'invoices')
  };

  const alice = await createAccount({ email: 'alice-pdf@example.com', name: 'Alice' });
  const bob = await createAccount({ email: 'bob-pdf@example.com', name: 'Bob' });

  const longOrder = {
    orderId: 'CL-ORD-LONG-1001',
    razorpayOrderId: 'order_RzpLongOrderId9988776655',
    accountId: alice._id,
    planId: 'pro_max_monthly',
    tier: 'pro_max',
    interval: 'monthly',
    provider: 'razorpay',
    amountMinor: 49900,
    discountMinor: 5000,
    currency: 'INR',
    providerSessionId: 'order_RzpLongOrderId9988776655',
    planSnapshot: { name: 'CodeLens Pro Max (Monthly)', version: '2026.1' },
    billingDetails: {
      name: 'Sri Venkata Subramanya Narasimha Murthy Chandrasekharan Enterprise Solutions LLP',
      email: 'alice-pdf@example.com',
      address: 'Floor 14, Prestige Tech Park, Outer Ring Road, Bellandur',
      state: 'Karnataka',
      country: 'IN',
      gstin: '29TESTCUSTGSTN1Z9'
    }
  };
  const longTx = {
    transactionId: 'tx-long-1',
    razorpayPaymentId: 'pay_RzpLongPaymentId11223344',
    providerPaymentId: 'pay_RzpLongPaymentId11223344',
    providerReference: 'pay_RzpLongPaymentId11223344',
    metadata: { paymentMethod: 'upi' }
  };

  const issued = await issueInvoiceForVerifiedPayment({
    order: longOrder,
    transaction: longTx,
    account: alice,
    periodStart: new Date('2026-12-01T00:00:00Z'),
    periodEnd: new Date('2027-01-01T00:00:00Z'),
    env: gstEnv
  });
  assert.equal(issued.created, true);
  assert.equal(issued.invoice.razorpayOrderId, 'order_RzpLongOrderId9988776655');
  assert.equal(issued.invoice.razorpayPaymentId, 'pay_RzpLongPaymentId11223344');
  assert.equal(issued.invoice.paymentMethod, 'upi');

  // Verify A4 single-page invariant
  assert.equal(countPdfPages(issued.pdfBuffer), 1, 'Standard GST invoice with long fields must fit on exactly 1 A4 page');
  const extractedText = extractPdfText(issued.pdfBuffer);
  assert.match(extractedText, new RegExp(issued.invoice.invoiceNumber));
  assert.match(extractedText, /TAX INVOICE/);
  assert.match(extractedText, /Razorpay/);
  assert.match(extractedText, /pay_RzpLongPaymentId11223344/);
  assert.match(extractedText, /Thank you for subscribing to CodeLens!/);
  assert.match(extractedText, /codelens044@gmail\.com/);
  assert.match(extractedText, /https:\/\/codelens\.app/);
  assert.doesNotMatch(extractedText, /undefined|NaN/);

  // Also check standard non-GST INR Pro ₹199 receipt renders on strictly 1 page
  const proReceiptBuf = await renderInvoicePdfBuffer({
    invoiceNumber: 'CL-RCPT-202612-0099',
    type: 'receipt',
    status: 'PAID',
    issuedAt: new Date('2026-12-08T00:00:00Z'),
    billingPeriodStart: new Date('2026-12-08T00:00:00Z'),
    billingPeriodEnd: new Date('2027-01-08T00:00:00Z'),
    sellerSnapshot: { businessName: 'CodeLens', businessLegalName: 'CodeLens', supportEmail: 'codelens044@gmail.com' },
    buyerSnapshot: { name: 'Standard Builder', email: 'builder@example.com' },
    planSnapshot: { name: 'CodeLens Pro (Monthly)', interval: 'monthly' },
    lineItems: [{ description: 'CodeLens Pro (Monthly)', planName: 'CodeLens Pro', quantity: 1, amountMinor: 19900 }],
    subtotalMinor: 19900,
    discountMinor: 0,
    taxableMinor: 19900,
    taxBreakdown: { taxApplied: false, regime: 'NONE', totalTaxMinor: 0 },
    totalMinor: 19900,
    currency: 'INR',
    paymentGateway: 'razorpay',
    razorpayOrderId: 'order_Pro199',
    razorpayPaymentId: 'pay_Pro199'
  });
  assert.equal(countPdfPages(proReceiptBuf), 1, 'Pro 199 receipt must render on exactly 1 A4 page');

  // D. Email content, attachments, production URL hygiene & deduplication
  const emailContent = buildInvoiceEmailContent({
    invoice: issued.invoice,
    appUrl: 'http://localhost:5173', // simulated misconfig in prod must NOT leak localhost!
    websiteUrl: 'https://codelens.app',
    supportEmail: 'codelens044@gmail.com',
    production: true
  });
  assert.equal(emailContent.subject, `Your CodeLens Invoice — ${issued.invoice.invoiceNumber}`);
  assert.match(emailContent.html, /Thank you for subscribing to CodeLens!/);
  assert.match(emailContent.html, /codelens044@gmail\.com/);
  assert.match(emailContent.html, /https:\/\/codelens\.app/);
  assert.doesNotMatch(emailContent.html, /localhost/);
  assert.doesNotMatch(emailContent.text, /localhost/);

  const sentPayloads = [];
  const captureTransport = {
    async sendMail(msg) {
      sentPayloads.push(msg);
      return { messageId: `msg-${sentPayloads.length}` };
    }
  };

  const firstEmail = await sendInvoiceConfirmationEmail({
    account: alice,
    invoice: issued.invoice,
    pdfBuffer: issued.pdfBuffer,
    transportOverride: captureTransport,
    env: gstEnv
  });
  assert.equal(firstEmail.sent, true);
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].subject, `Your CodeLens Invoice — ${issued.invoice.invoiceNumber}`);
  assert.equal(sentPayloads[0].attachments.length, 1);
  assert.equal(sentPayloads[0].attachments[0].filename, `${issued.invoice.invoiceNumber}.pdf`);
  assert.equal(sentPayloads[0].attachments[0].contentType, 'application/pdf');

  // Duplicate initial confirmation send is suppressed cleanly
  const dupEmail = await sendInvoiceConfirmationEmail({
    account: alice,
    invoice: issued.invoice,
    transportOverride: captureTransport,
    env: gstEnv
  });
  assert.equal(dupEmail.skipped, true);
  assert.equal(dupEmail.deduplicated, true);
  assert.equal(sentPayloads.length, 1);

  // Invoice record reflects delivered email status cleanly
  const aliceInvAfterEmail = await saasStore.getInvoiceByNumber(issued.invoice.invoiceNumber);
  assert.equal(aliceInvAfterEmail.emailDeliveryStatus, 'sent');
  assert.ok(aliceInvAfterEmail.emailSentAt);

  // E. Resend service & cooldown & ownership checks + zero duplicate InvoiceRecord
  const resend1 = await resendInvoiceEmail({
    invoiceNumber: issued.invoice.invoiceNumber,
    accountId: alice._id,
    cooldownMs: 15000,
    transportOverride: captureTransport,
    env: gstEnv
  });
  assert.equal(resend1.sent, true);
  assert.equal(sentPayloads.length, 2);
  assert.equal((await saasStore.listInvoicesByAccount(alice._id)).length, 1, 'Resend must never create a duplicate InvoiceRecord');

  // Immediate repeat resend triggers cooldown (429)
  await assert.rejects(
    () => resendInvoiceEmail({
      invoiceNumber: issued.invoice.invoiceNumber,
      accountId: alice._id,
      cooldownMs: 15000,
      transportOverride: captureTransport,
      env: gstEnv
    }),
    err => err.status === 429 && err.code === 'RESEND_COOLDOWN'
  );

  // Wrong user cannot resend (404)
  await assert.rejects(
    () => resendInvoiceEmail({
      invoiceNumber: issued.invoice.invoiceNumber,
      accountId: bob._id,
      transportOverride: captureTransport,
      env: gstEnv
    }),
    err => err.status === 404
  );

  // Unverified / VOID invoice cannot be emailed (400)
  await saasStore.updateInvoiceStatus(issued.invoice.invoiceNumber, 'VOID');
  await assert.rejects(
    () => resendInvoiceEmail({
      invoiceNumber: issued.invoice.invoiceNumber,
      accountId: alice._id,
      cooldownMs: 0,
      transportOverride: captureTransport,
      env: gstEnv
    }),
    err => err.status === 400 && err.code === 'INVOICE_NOT_SENDABLE'
  );
  await saasStore.updateInvoiceStatus(issued.invoice.invoiceNumber, 'PAID');

  // F. HTTP Endpoint verification (auth, ownership, PDF download, and POST /resend)
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(extractSession);
  app.use('/api', createBillingRouter({ demoBilling: false }));
  app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({ error: err.message, code: err.code || 'ERR' });
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise(resolve => server.close(resolve));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;
  const aliceToken = jwt.sign({ sub: alice._id }, authSecret, { expiresIn: '1h' });
  const bobToken = jwt.sign({ sub: bob._id }, authSecret, { expiresIn: '1h' });

  // Unauthenticated access denied (401)
  const unauthRes = await fetch(`${baseUrl}/billing/invoices/${encodeURIComponent(issued.invoice.invoiceNumber)}/resend`, {
    method: 'POST'
  });
  assert.equal(unauthRes.status, 401);

  // Wrong owner denied (404)
  const bobPdfRes = await fetch(`${baseUrl}/billing/invoices/${encodeURIComponent(issued.invoice.invoiceNumber)}/pdf`, {
    headers: { Cookie: `devpulse_session=${bobToken}` }
  });
  assert.equal(bobPdfRes.status, 404);

  const bobResendRes = await fetch(`${baseUrl}/billing/invoices/${encodeURIComponent(issued.invoice.invoiceNumber)}/resend`, {
    method: 'POST',
    headers: { Cookie: `devpulse_session=${bobToken}` }
  });
  assert.equal(bobResendRes.status, 404);

  // Authorized owner PDF download returns valid 1-page %PDF-
  const alicePdfRes = await fetch(`${baseUrl}/billing/invoices/${encodeURIComponent(issued.invoice.invoiceNumber)}/pdf`, {
    headers: { Cookie: `devpulse_session=${aliceToken}` }
  });
  assert.equal(alicePdfRes.status, 200);
  assert.match(alicePdfRes.headers.get('content-type') || '', /application\/pdf/);
  const downloadedBuf = Buffer.from(await alicePdfRes.arrayBuffer());
  assert.equal(downloadedBuf.subarray(0, 5).toString('utf8'), '%PDF-');
  assert.equal(countPdfPages(downloadedBuf), 1);

  // Authorized owner resend hits cooldown from prior immediate resend above -> 429; test fresh invoice HTTP resend 200!
  const order2 = {
    ...longOrder,
    orderId: 'CL-ORD-HTTP-200',
    razorpayOrderId: 'order_Http200',
    providerSessionId: 'order_Http200',
    discountMinor: 0
  };
  const issued2 = await issueInvoiceForVerifiedPayment({
    order: order2,
    transaction: longTx,
    account: alice,
    periodStart: new Date('2026-12-01T00:00:00Z'),
    periodEnd: new Date('2027-01-01T00:00:00Z'),
    env: gstEnv
  });
  const aliceResend200 = await fetch(`${baseUrl}/billing/invoices/${encodeURIComponent(issued2.invoice.invoiceNumber)}/resend`, {
    method: 'POST',
    headers: { Cookie: `devpulse_session=${aliceToken}` }
  });
  assert.equal(aliceResend200.status, 200);
  const resendBody = await aliceResend200.json();
  assert.equal(resendBody.sent, true);
  assert.equal(resendBody.invoiceNumber, issued2.invoice.invoiceNumber);
  assert.equal(resendBody.deliveryStatus, 'sent');
});

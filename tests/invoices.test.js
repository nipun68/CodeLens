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

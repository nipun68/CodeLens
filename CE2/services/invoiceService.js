import { getBillingConfig } from '../config/billingConfig.js';
import { saasStore } from '../models/index.js';
import { saveInvoicePdfFile, loadOrRenderInvoicePdf } from './pdfInvoiceService.js';

/**
 * Computes tax breakdown strictly from configured seller registration, tax mode & buyer jurisdiction.
 * Never invents GSTIN, tax rates, or GST Tax Invoice status.
 *
 * Financial invariant:
 *   taxableMinor = Math.max(0, subtotalBeforeTaxMinor - discountMinor)
 *   taxableMinor + totalTaxMinor === grandTotalMinor (in integer minor units / paise)
 */
export function computeTaxBreakdown({
  totalMinor,
  baseSubtotalMinor = null,
  discountMinor = 0,
  sellerConfig = {},
  buyerDetails = {},
  currency = 'INR'
}) {
  const safeDiscount = Math.max(0, Math.round(Number(discountMinor || 0)));
  const taxMode = String(sellerConfig.taxMode || 'inclusive').toLowerCase() === 'exclusive' ? 'exclusive' : 'inclusive';
  const sellerCountry = String(sellerConfig.businessCountry || 'IN').trim().toUpperCase();
  const rawBuyerCountry = String(buyerDetails.country || sellerCountry || 'IN').trim().toUpperCase();
  const isInternationalNonIndia = sellerCountry === 'IN' && rawBuyerCountry !== 'IN' && rawBuyerCountry !== 'INDIA';

  const isGstEligible = Boolean(
    sellerConfig.isGstTaxInvoiceEligible &&
    sellerConfig.businessGstin &&
    sellerConfig.taxRatePercent > 0
  );

  // Determine gross/base figures cleanly
  if (!isGstEligible || (isInternationalNonIndia && buyerDetails.applyDomesticGst !== true)) {
    const netTotalMinor = Math.max(0, Math.round(Number(baseSubtotalMinor ?? totalMinor ?? 0)) - (baseSubtotalMinor != null ? safeDiscount : 0));
    const displaySubtotalMinor = baseSubtotalMinor != null ? Math.max(0, Math.round(Number(baseSubtotalMinor))) : netTotalMinor + safeDiscount;
    const taxableMinor = Math.max(0, displaySubtotalMinor - safeDiscount);
    const regime = isGstEligible && isInternationalNonIndia ? 'EXPORT_ZERO_RATED' : 'NONE';
    return {
      documentType: isGstEligible ? 'invoice' : 'receipt',
      taxApplied: false,
      taxMode,
      regime,
      ratePercent: 0,
      cessPercent: 0,
      grossSubtotalMinor: displaySubtotalMinor,
      discountMinor: safeDiscount,
      subtotalMinor: taxableMinor,
      taxableMinor,
      totalTaxMinor: 0,
      cgstRate: 0,
      cgstMinor: 0,
      sgstRate: 0,
      sgstMinor: 0,
      igstRate: 0,
      igstMinor: 0,
      cessMinor: 0,
      sacCode: isGstEligible ? (sellerConfig.taxSacCode || '') : '',
      placeOfSupply: buyerDetails.state || (isInternationalNonIndia ? rawBuyerCountry : sellerConfig.businessState || ''),
      totalMinor: netTotalMinor,
      taxNote: isInternationalNonIndia
        ? 'International supply outside India — zero-rated / domestic Indian GST not applicable.'
        : 'No GST applied (unregistered or tax disabled). Issued as a payment receipt.'
    };
  }

  const rate = Number(sellerConfig.taxRatePercent || 0);
  const cessPercent = Number(sellerConfig.taxCessPercent || 0);
  const combinedRate = rate + cessPercent;

  let grossSubtotalMinor;
  let taxableMinor;
  let totalTaxMinor;
  let grandTotalMinor;

  if (taxMode === 'exclusive') {
    const base = Math.max(0, Math.round(Number(baseSubtotalMinor ?? totalMinor ?? 0)));
    grossSubtotalMinor = base;
    taxableMinor = Math.max(0, base - safeDiscount);
    const gstTaxMinor = Math.round((taxableMinor * rate) / 100);
    const cessMinorCalc = Math.round((taxableMinor * cessPercent) / 100);
    totalTaxMinor = gstTaxMinor + cessMinorCalc;
    grandTotalMinor = taxableMinor + totalTaxMinor;
  } else {
    // Inclusive pricing: charged amount already includes tax; discount (if any) applied before tax
    const netChargedMinor = baseSubtotalMinor != null
      ? Math.max(0, Math.round(Number(baseSubtotalMinor)) - safeDiscount)
      : Math.max(0, Math.round(Number(totalMinor ?? 0)));
    taxableMinor = Math.round((netChargedMinor * 100) / (100 + combinedRate));
    totalTaxMinor = netChargedMinor - taxableMinor;
    grossSubtotalMinor = taxableMinor + safeDiscount;
    grandTotalMinor = netChargedMinor;
  }

  const cessMinor = cessPercent > 0
    ? Math.min(totalTaxMinor, Math.round((totalTaxMinor * cessPercent) / combinedRate))
    : 0;
  const gstMinor = totalTaxMinor - cessMinor;

  const sellerState = (sellerConfig.businessState || '').trim().toLowerCase();
  const sellerStateCode = (sellerConfig.businessStateCode || '').trim().toUpperCase();
  const buyerState = (buyerDetails.state || sellerConfig.businessState || '').trim().toLowerCase();
  const buyerStateCode = (buyerDetails.stateCode || '').trim().toUpperCase();
  const isInterstate = Boolean(
    (sellerStateCode && buyerStateCode && sellerStateCode !== buyerStateCode) ||
    (sellerState && buyerState && sellerState !== buyerState)
  );
  const placeOfSupply = buyerDetails.state || sellerConfig.businessState || 'India';
  const sacCode = sellerConfig.taxSacCode || '';

  if (currency === 'INR') {
    if (isInterstate) {
      return {
        documentType: 'invoice',
        taxApplied: true,
        taxMode,
        regime: 'IGST',
        ratePercent: rate,
        cessPercent,
        grossSubtotalMinor,
        discountMinor: safeDiscount,
        subtotalMinor: taxableMinor,
        taxableMinor,
        totalTaxMinor,
        cgstRate: 0,
        cgstMinor: 0,
        sgstRate: 0,
        sgstMinor: 0,
        igstRate: rate,
        igstMinor: gstMinor,
        cessMinor,
        sacCode,
        placeOfSupply,
        totalMinor: grandTotalMinor,
        taxNote: `Interstate supply (IGST ${rate}%${cessPercent ? ` + Cess ${cessPercent}%` : ''}). Place of supply: ${placeOfSupply}. SAC ${sacCode || 'N/A'}.`
      };
    }
    const halfRate = rate / 2;
    const cgstMinor = Math.floor(gstMinor / 2);
    const sgstMinor = gstMinor - cgstMinor;
    return {
      documentType: 'invoice',
      taxApplied: true,
      taxMode,
      regime: 'CGST_SGST',
      ratePercent: rate,
      cessPercent,
      grossSubtotalMinor,
      discountMinor: safeDiscount,
      subtotalMinor: taxableMinor,
      taxableMinor,
      totalTaxMinor,
      cgstRate: halfRate,
      cgstMinor,
      sgstRate: halfRate,
      sgstMinor,
      igstRate: 0,
      igstMinor: 0,
      cessMinor,
      sacCode,
      placeOfSupply,
      totalMinor: grandTotalMinor,
      taxNote: `Intrastate supply (CGST ${halfRate}% + SGST ${halfRate}%${cessPercent ? ` + Cess ${cessPercent}%` : ''}). Place of supply: ${placeOfSupply}. SAC ${sacCode || 'N/A'}.`
    };
  }

  return {
    documentType: 'invoice',
    taxApplied: true,
    taxMode,
    regime: 'STANDARD_TAX',
    ratePercent: rate,
    cessPercent,
    grossSubtotalMinor,
    discountMinor: safeDiscount,
    subtotalMinor: taxableMinor,
    taxableMinor,
    totalTaxMinor,
    cgstRate: 0,
    cgstMinor: 0,
    sgstRate: 0,
    sgstMinor: 0,
    igstRate: 0,
    igstMinor: 0,
    cessMinor,
    sacCode,
    placeOfSupply,
    totalMinor: grandTotalMinor,
    taxNote: `Tax included at ${rate}%.`
  };
}

async function generateNextInvoiceNumber(prefix) {
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const fullPrefix = `${prefix}-${ym}-`;
  const count = await saasStore.countInvoicesForPrefix(fullPrefix);
  return `${fullPrefix}${String(count + 1).padStart(4, '0')}`;
}

/**
 * Generates an immutable invoice/receipt record after verified payment.
 * Idempotent per (orderId, type): duplicate calls/webhooks return the existing invoice.
 */
export async function issueInvoiceForVerifiedPayment({
  order,
  transaction,
  account,
  periodStart,
  periodEnd,
  env = process.env
}) {
  const billingCfg = getBillingConfig(env);
  const sellerCfg = billingCfg.invoice;
  const discountMinor = Math.max(0, Number(order.discountMinor || order.billingDetails?.discountMinor || 0));
  const taxBreakdown = computeTaxBreakdown({
    totalMinor: order.amountMinor,
    discountMinor,
    sellerConfig: sellerCfg,
    buyerDetails: order.billingDetails || {},
    currency: order.currency
  });

  const docType = taxBreakdown.documentType; // 'invoice' or 'receipt'
  const existing = await saasStore.getInvoiceByOrderAndType(order.orderId, docType);
  if (existing) {
    return { created: false, invoice: existing };
  }

  const prefix = docType === 'invoice' ? 'CL-INV' : 'CL-RCPT';
  const invoiceNumber = await generateNextInvoiceNumber(prefix);
  const razorpayOrderId = order.razorpayOrderId || order.providerSessionId || null;
  const razorpayPaymentId = transaction?.razorpayPaymentId || transaction?.providerPaymentId || null;
  const paymentMethod = transaction?.metadata?.paymentMethod || order.metadata?.paymentMethod || null;
  const paymentReference = transaction?.providerReference || razorpayPaymentId || razorpayOrderId || order.orderId;

  const invoicePayload = {
    invoiceNumber,
    accountId: account._id,
    orderId: order.orderId,
    transactionId: transaction?.transactionId || null,
    type: docType,
    parentInvoiceId: null,
    sellerSnapshot: {
      businessName: sellerCfg.businessName,
      businessLegalName: sellerCfg.businessLegalName,
      businessAddress: sellerCfg.businessAddress,
      businessState: sellerCfg.businessState,
      businessStateCode: sellerCfg.businessStateCode,
      businessCountry: sellerCfg.businessCountry,
      businessGstin: sellerCfg.businessGstin,
      websiteUrl: sellerCfg.websiteUrl || '',
      supportEmail: sellerCfg.supportEmail,
      invoiceTerms: sellerCfg.invoiceTerms
    },
    buyerSnapshot: {
      accountId: account._id,
      name: order.billingDetails?.name || account.state?.profile?.name || 'CodeLens User',
      email: account.email || order.billingDetails?.email || '',
      address: order.billingDetails?.address || '',
      state: order.billingDetails?.state || '',
      stateCode: order.billingDetails?.stateCode || '',
      country: order.billingDetails?.country || '',
      gstin: order.billingDetails?.gstin || ''
    },
    planSnapshot: {
      planId: order.planId,
      name: order.planSnapshot?.name || 'CodeLens Pro',
      interval: order.interval,
      version: order.planSnapshot?.version || '2026.1'
    },
    lineItems: [
      {
        description: String(order.planSnapshot?.name || 'CodeLens Pro').toLowerCase().includes(String(order.interval || '').toLowerCase())
          ? (order.planSnapshot?.name || 'CodeLens Pro')
          : `${order.planSnapshot?.name || 'CodeLens Pro'} (${order.interval})`,
        planName: (order.planSnapshot?.name || 'CodeLens Pro').replace(/\s*\([^)]*\)\s*$/, ''),
        sacCode: sellerCfg.isGstTaxInvoiceEligible ? sellerCfg.taxSacCode : '',
        quantity: 1,
        unitPriceMinor: taxBreakdown.grossSubtotalMinor ?? taxBreakdown.subtotalMinor,
        amountMinor: taxBreakdown.grossSubtotalMinor ?? taxBreakdown.subtotalMinor
      }
    ],
    subtotalMinor: taxBreakdown.grossSubtotalMinor ?? taxBreakdown.subtotalMinor,
    discountMinor: taxBreakdown.discountMinor || 0,
    taxableMinor: taxBreakdown.taxableMinor ?? taxBreakdown.subtotalMinor,
    taxBreakdown,
    totalMinor: taxBreakdown.totalMinor ?? order.amountMinor,
    currency: order.currency,
    status: 'PAID',
    paymentGateway: order.provider || 'razorpay',
    razorpayOrderId,
    razorpayPaymentId,
    paymentMethod,
    paymentReference,
    billingPeriodStart: periodStart,
    billingPeriodEnd: periodEnd,
    pdfFileName: `${invoiceNumber}.pdf`,
    emailDeliveryStatus: 'queued',
    emailSentAt: null,
    lastEmailError: null,
    issuedAt: new Date()
  };

  const savedPdf = await saveInvoicePdfFile(invoicePayload, sellerCfg.storageDir);
  invoicePayload.pdfFileName = savedPdf.fileName;

  const result = await saasStore.createInvoiceRecord(invoicePayload);
  return { ...result, pdfBuffer: savedPdf.buffer };
}

/**
 * Issues an immutable Credit Note on verified refund without altering the original invoice's snapshot.
 */
export async function issueCreditNoteForRefund({ order, transaction, account, reason = 'Subscription refund', env = process.env }) {
  const existingCn = await saasStore.getInvoiceByOrderAndType(order.orderId, 'credit_note');
  if (existingCn) return { created: false, invoice: existingCn };

  const billingCfg = getBillingConfig(env);
  const original =
    (await saasStore.getInvoiceByOrderAndType(order.orderId, 'invoice')) ||
    (await saasStore.getInvoiceByOrderAndType(order.orderId, 'receipt'));

  const invoiceNumber = await generateNextInvoiceNumber('CL-CN');
  const cnPayload = {
    invoiceNumber,
    accountId: account._id,
    orderId: order.orderId,
    transactionId: transaction?.transactionId || null,
    type: 'credit_note',
    parentInvoiceId: original?.invoiceNumber || null,
    sellerSnapshot: original?.sellerSnapshot || {
      businessName: billingCfg.invoice.businessName,
      businessLegalName: billingCfg.invoice.businessLegalName,
      businessAddress: billingCfg.invoice.businessAddress,
      businessGstin: billingCfg.invoice.businessGstin,
      websiteUrl: billingCfg.invoice.websiteUrl || '',
      supportEmail: billingCfg.invoice.supportEmail,
      invoiceTerms: reason
    },
    buyerSnapshot: original?.buyerSnapshot || {
      accountId: account._id,
      name: account.state?.profile?.name || 'CodeLens User',
      email: account.email || ''
    },
    planSnapshot: original?.planSnapshot || {
      planId: order.planId,
      name: 'CodeLens Pro',
      interval: order.interval
    },
    lineItems: [
      {
        description: `Refund / Credit Note: ${reason}`,
        planName: original?.planSnapshot?.name || 'CodeLens Pro',
        quantity: 1,
        unitPriceMinor: -(original?.taxableMinor ?? original?.subtotalMinor ?? order.amountMinor),
        amountMinor: -(original?.taxableMinor ?? original?.subtotalMinor ?? order.amountMinor)
      }
    ],
    subtotalMinor: -(original?.taxableMinor ?? original?.subtotalMinor ?? order.amountMinor),
    discountMinor: 0,
    taxableMinor: -(original?.taxableMinor ?? original?.subtotalMinor ?? order.amountMinor),
    taxBreakdown: original?.taxBreakdown || { taxApplied: false, regime: 'NONE', totalTaxMinor: 0 },
    totalMinor: -order.amountMinor,
    currency: order.currency,
    status: 'CREDIT_NOTE_ISSUED',
    paymentGateway: original?.paymentGateway || order.provider || 'razorpay',
    razorpayOrderId: original?.razorpayOrderId || order.razorpayOrderId || order.providerSessionId || null,
    razorpayPaymentId: original?.razorpayPaymentId || transaction?.razorpayPaymentId || transaction?.providerPaymentId || null,
    paymentMethod: original?.paymentMethod || transaction?.metadata?.paymentMethod || null,
    paymentReference: transaction?.providerReference || original?.paymentReference || order.orderId,
    billingPeriodStart: original?.billingPeriodStart || null,
    billingPeriodEnd: original?.billingPeriodEnd || null,
    pdfFileName: `${invoiceNumber}.pdf`,
    emailDeliveryStatus: 'queued',
    issuedAt: new Date()
  };

  const savedPdf = await saveInvoicePdfFile(cnPayload, billingCfg.invoice.storageDir);
  cnPayload.pdfFileName = savedPdf.fileName;

  const created = await saasStore.createInvoiceRecord(cnPayload);
  if (original) {
    await saasStore.updateInvoiceStatus(original.invoiceNumber, 'REFUNDED');
  }
  return { ...created, pdfBuffer: savedPdf.buffer };
}

export async function listUserInvoices(accountId) {
  return saasStore.listInvoicesByAccount(accountId);
}

export async function getAuthorizedInvoice(invoiceNumber, accountId) {
  const invoice = await saasStore.getInvoiceByNumber(invoiceNumber);
  if (!invoice || invoice.accountId !== accountId) {
    throw Object.assign(new Error('Invoice not found.'), { status: 404, code: 'INVOICE_NOT_FOUND' });
  }
  return invoice;
}

export async function getAuthorizedInvoicePdf(invoiceNumber, accountId, env = process.env) {
  const invoice = await getAuthorizedInvoice(invoiceNumber, accountId);
  const storageDir = getBillingConfig(env).invoice.storageDir;
  const buffer = await loadOrRenderInvoicePdf(invoice, storageDir);
  return { invoice, buffer };
}

export default {
  computeTaxBreakdown,
  issueInvoiceForVerifiedPayment,
  issueCreditNoteForRefund,
  listUserInvoices,
  getAuthorizedInvoice,
  getAuthorizedInvoicePdf
};

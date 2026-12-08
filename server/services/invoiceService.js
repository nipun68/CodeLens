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

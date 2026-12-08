import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { getBillingConfig } from '../config/billingConfig.js';

const PALETTE = {
  navy: '#0f172a',
  slate: '#334155',
  muted: '#64748b',
  border: '#e2e8f0',
  borderStrong: '#cbd5e1',
  surface: '#f8fafc',
  white: '#ffffff',
  accent: '#1f6f54',
  accentSoft: '#ecfdf5',
  accentText: '#166534',
  warnSoft: '#fef2f2',
  warnText: '#991b1b',
  amberSoft: '#fffbeb',
  amberText: '#92400e'
};

/**
 * Formats minor units for HTML emails and UI responses (with localized currency symbols).
 */
export function formatMoney(amountMinor, currency = 'INR') {
  const value = Number(amountMinor || 0) / 100;
  const code = String(currency || 'INR').toUpperCase();
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value);
  } catch {
    return `${code} ${value.toFixed(2)}`;
  }
}

/**
 * Formats minor units for built-in PDF Helvetica fonts (WinAnsi-safe ASCII currency code).
 * Built-in Type1 Helvetica does not include the U+20B9 Rupee glyph, so using the ISO code
 * guarantees crisp rendering across Windows, Linux, and macOS PDF viewers.
 */
export function formatPdfMoney(amountMinor, currency = 'INR') {
  const numeric = Number(amountMinor || 0) / 100;
  const sign = numeric < 0 ? '-' : '';
  const absValue = Math.abs(numeric);
  const code = String(currency || 'INR').toUpperCase();
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  const formattedNumber = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(absValue);
  return `${sign}${code} ${formattedNumber}`;
}

function cleanText(val, fallback = '') {
  const s = String(val ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s || fallback;
}

function truncateText(val, maxLen = 120) {
  const s = cleanText(val);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

function formatDateIso(val) {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toISOString().slice(0, 10);
}

function drawCodeLensLogo(doc, x, y) {
  doc.save();
  doc.roundedRect(x, y, 26, 26, 5).fill(PALETTE.navy);
  doc.circle(x + 13, y + 13, 8).lineWidth(1.8).stroke(PALETTE.accent);
  doc.circle(x + 13, y + 13, 3.2).fill('#34d399');
  doc.restore();
}

function drawStatusBadge(doc, status, xRight, y) {
  const label = String(status || 'PAID').toUpperCase();
  let bg = PALETTE.accentSoft;
  let fg = PALETTE.accentText;
  if (label === 'REFUNDED' || label === 'CREDIT_NOTE_ISSUED') {
    bg = PALETTE.amberSoft;
    fg = PALETTE.amberText;
  } else if (label === 'VOID' || label === 'FAILED') {
    bg = PALETTE.warnSoft;
    fg = PALETTE.warnText;
  }
  doc.font('Helvetica-Bold').fontSize(8);
  const textW = doc.widthOfString(label);
  const pillW = Math.max(54, textW + 18);
  const pillX = xRight - pillW;
  doc.roundedRect(pillX, y, pillW, 17, 8).fill(bg);
  doc.fillColor(fg).text(label, pillX, y + 4.5, { width: pillW, align: 'center', lineBreak: false });
}

/**
 * Generates a modern single-page A4 vector PDF buffer from an immutable InvoiceRecord snapshot.
 * Multi-page flow triggers only when an invoice carries unusually many line items.
 */
export function renderInvoicePdfBuffer(invoice) {
  return new Promise((resolve, reject) => {
    try {
      const marginX = 36;
      const marginTop = 28;
      const marginBottom = 28;
      const doc = new PDFDocument({
        size: 'A4',
        margins: { top: marginTop, bottom: marginBottom, left: marginX, right: marginX },
        bufferPages: true,
        info: {
          Title: `${invoice.type === 'invoice' ? 'Tax Invoice' : invoice.type === 'credit_note' ? 'Credit Note' : 'Payment Receipt'} ${invoice.invoiceNumber}`,
          Author: invoice.sellerSnapshot?.businessLegalName || 'CodeLens',
          Subject: `CodeLens Billing Document ${invoice.invoiceNumber}`
        }
      });

      const chunks = [];
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageW = doc.page.width; // 595.28
      const pageH = doc.page.height; // 841.89
      const contentW = pageW - marginX * 2; // 523.28
      const rightEdge = pageW - marginX;
      const safeContentBottomY = pageH - marginBottom - 40; // ~773pt so footer at 780 never spills

      const seller = invoice.sellerSnapshot || {};
      const buyer = invoice.buyerSnapshot || {};
      const tax = invoice.taxBreakdown || {};
      const isCreditNote = invoice.type === 'credit_note';
      const isTaxInvoice = invoice.type === 'invoice' || Boolean(tax.taxApplied);
      const docTitle = isCreditNote ? 'CREDIT NOTE' : isTaxInvoice ? 'TAX INVOICE' : 'PAYMENT RECEIPT';
      const currency = String(invoice.currency || 'INR').toUpperCase();

      // 1. Top navy + CodeLens emerald accent strip
      doc.rect(0, 0, pageW, 6).fill(PALETTE.navy);
      doc.rect(0, 0, 150, 6).fill(PALETTE.accent);

      // 2. Header band: Brand + Seller on left, Document title + Status + Metadata on right
      const headerTop = 22;
      drawCodeLensLogo(doc, marginX, headerTop);

      doc.fillColor(PALETTE.navy).font('Helvetica-Bold').fontSize(14.5)
        .text(truncateText(seller.businessName || 'CodeLens', 40), marginX + 34, headerTop + 1, { width: 225, lineBreak: false });
      doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8)
        .text('Program Intelligence Platform', marginX + 34, headerTop + 17, { width: 225, lineBreak: false });

      let sellerY = headerTop + 33;
      const sellerLines = [];
      if (seller.businessLegalName && cleanText(seller.businessLegalName) !== cleanText(seller.businessName)) {
        sellerLines.push(truncateText(seller.businessLegalName, 64));
      }
      if (seller.businessGstin) {
        sellerLines.push(`GSTIN: ${cleanText(seller.businessGstin)}`);
      }
      const addressParts = [seller.businessAddress, seller.businessState, seller.businessCountry].map(v => cleanText(v)).filter(Boolean);
      if (addressParts.length > 0) {
        sellerLines.push(truncateText(addressParts.join(', '), 82));
      }
      if (seller.supportEmail) {
        sellerLines.push(`Support: ${cleanText(seller.supportEmail)}`);
      }
      if (seller.websiteUrl) {
        sellerLines.push(`Web: ${truncateText(seller.websiteUrl, 55)}`);
      }

      doc.fillColor(PALETTE.slate).font('Helvetica').fontSize(8);
      for (const line of sellerLines) {
        const h = doc.heightOfString(line, { width: 268 });
        doc.text(line, marginX, sellerY, { width: 268 });
        sellerY += h + 2;
      }

      // Right header column
      doc.fillColor(PALETTE.navy).font('Helvetica-Bold').fontSize(15)
        .text(docTitle, rightEdge - 220, headerTop, { width: 220, align: 'right', lineBreak: false });
      drawStatusBadge(doc, invoice.status || 'PAID', rightEdge, headerTop + 20);

      let metaY = headerTop + 44;
      const metaRows = [
        ['Document No.', invoice.invoiceNumber],
        ['Issue Date', formatDateIso(invoice.issuedAt)],
        ['Billing Period', invoice.billingPeriodStart ? `${formatDateIso(invoice.billingPeriodStart)} to ${formatDateIso(invoice.billingPeriodEnd)}` : 'One-time / Adjustment']
      ];
      if (invoice.parentInvoiceId) {
        metaRows.push(['Original Ref', invoice.parentInvoiceId]);
      }

      for (const [label, value] of metaRows) {
        doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8)
          .text(label, rightEdge - 225, metaY, { width: 82, align: 'right', lineBreak: false });
        doc.fillColor(PALETTE.navy).font('Helvetica-Bold').fontSize(8.2)
          .text(truncateText(value, 34), rightEdge - 138, metaY, { width: 138, align: 'right', lineBreak: false });
        metaY += 13;
      }

      const headerBottom = Math.max(sellerY, metaY) + 8;
      doc.moveTo(marginX, headerBottom).lineTo(rightEdge, headerBottom).lineWidth(0.8).stroke(PALETTE.border);

      // 3. Two-column Info Cards: BILLED TO & PAYMENT DETAILS
      const cardsTop = headerBottom + 10;
      const colGap = 14;
      const colW = (contentW - colGap) / 2; // ~254.6pt each
      const leftCardX = marginX;
      const rightCardX = marginX + colW + colGap;

      const buyerName = truncateText(buyer.name || 'CodeLens Subscriber', 110);
      const buyerEmail = truncateText(buyer.email || '-', 64);
      const buyerAddressParts = [buyer.address, buyer.state, buyer.country].map(v => cleanText(v)).filter(Boolean);
      const buyerAddress = buyerAddressParts.length ? truncateText(buyerAddressParts.join(', '), 90) : '';
      const buyerGstin = cleanText(buyer.gstin);

      // Measure left & right card heights accurately before stroking boxes
      let leftContentH = 22;
      doc.font('Helvetica-Bold').fontSize(9.5);
      leftContentH += doc.heightOfString(buyerName, { width: colW - 22 }) + 3;
      doc.font('Helvetica').fontSize(8.2);
      leftContentH += doc.heightOfString(buyerEmail, { width: colW - 22 }) + 3;
      if (buyerAddress) {
        leftContentH += doc.heightOfString(buyerAddress, { width: colW - 22 }) + 3;
      }
      if (tax.placeOfSupply && isTaxInvoice) {
        leftContentH += 12;
      }
      if (buyerGstin) {
        leftContentH += 12;
      }

      const gatewayName = cleanText(invoice.paymentGateway || 'Razorpay');
      const gatewayLabel = gatewayName.toLowerCase() === 'razorpay' ? 'Razorpay' : gatewayName;
      const rzpOrder = truncateText(invoice.razorpayOrderId || invoice.orderId || '-', 32);
      const rzpPayment = truncateText(invoice.razorpayPaymentId || invoice.paymentReference || '-', 32);
      const methodStr = cleanText(invoice.paymentMethod) ? `${cleanText(invoice.paymentMethod).toUpperCase()} · ${currency}` : currency;

      const paymentInfoRows = [
        ['Gateway', gatewayLabel],
        ['Payment ID', rzpPayment],
        ['Order ID', rzpOrder],
        ['Method', methodStr]
      ];
      const rightContentH = 22 + paymentInfoRows.length * 13 + 6;
      const cardH = Math.max(82, leftContentH + 6, rightContentH);

      // Paint both card backgrounds first
      doc.roundedRect(leftCardX, cardsTop, colW, cardH, 6).fillAndStroke(PALETTE.surface, PALETTE.border);
      doc.roundedRect(rightCardX, cardsTop, colW, cardH, 6).fillAndStroke(PALETTE.surface, PALETTE.border);

      // Render left card content
      let curLeftY = cardsTop + 9;
      doc.fillColor(PALETTE.muted).font('Helvetica-Bold').fontSize(7.5)
        .text('BILLED TO', leftCardX + 11, curLeftY, { width: colW - 22, lineBreak: false });
      curLeftY += 12;

      doc.fillColor(PALETTE.navy).font('Helvetica-Bold').fontSize(9.5);
      const bNameH = doc.heightOfString(buyerName, { width: colW - 22 });
      doc.text(buyerName, leftCardX + 11, curLeftY, { width: colW - 22 });
      curLeftY += bNameH + 2;

      doc.fillColor(PALETTE.slate).font('Helvetica').fontSize(8.2);
      const bEmailH = doc.heightOfString(buyerEmail, { width: colW - 22 });
      doc.text(buyerEmail, leftCardX + 11, curLeftY, { width: colW - 22 });
      curLeftY += bEmailH + 2;

      if (buyerAddress) {

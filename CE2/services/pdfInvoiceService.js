import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { getBillingConfig } from '../config/billingConfig.js';

const PALETTE = {
  ground: '#07090e',
  panel: '#10141c',
  surface: '#101522',
  ink: '#f4f5f7',
  muted: '#c9ced8',
  border: '#303139',
  borderStrong: '#434654',
  white: '#ffffff',
  accent: '#ff951f',
  accentSoft: '#261a0d',
  accentText: '#ff951f',
  value: '#edcd8c',
  warnSoft: '#2b1318',
  warnText: '#f87171',
  amberSoft: '#241e12',
  amberText: '#edcd8c'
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
  // Rounded dark panel with CodeLens orange border (matches .brand-mark)
  doc.roundedRect(x, y, 28, 28, 5).fillAndStroke(PALETTE.panel, PALETTE.accent);
  // GitBranch vector icon in #ff951f
  const sx = x + 5;
  const sy = y + 4.5;
  doc.lineWidth(1.8).lineCap('round').lineJoin('round').strokeColor(PALETTE.accent);
  // Left vertical branch stem
  doc.moveTo(sx + 5, sy + 2.5).lineTo(sx + 5, sy + 13.5).stroke();
  // Curved merge/branch arm from top-right node to lower-left node
  doc.moveTo(sx + 13.5, sy + 6.8)
    .bezierCurveTo(sx + 13.5, sy + 11.2, sx + 9.2, sy + 13.5, sx + 5, sy + 13.5)
    .stroke();
  // Branch nodes
  doc.circle(sx + 13.5, sy + 4.5, 2.3).lineWidth(1.6).fillAndStroke(PALETTE.panel, PALETTE.accent);
  doc.circle(sx + 5, sy + 15.8, 2.3).lineWidth(1.6).fillAndStroke(PALETTE.panel, PALETTE.accent);
  doc.restore();
}

function paintDarkPageBase(doc, pageW, pageH) {
  doc.rect(0, 0, pageW, pageH).fill(PALETTE.ground);
  doc.rect(0, 0, pageW, 6).fill(PALETTE.panel);
  doc.rect(0, 0, 155, 6).fill(PALETTE.accent);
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

      // 1. Dark project theme base + CodeLens orange accent strip
      paintDarkPageBase(doc, pageW, pageH);

      // 2. Header band: Brand + Seller on left, Document title + Status + Metadata on right
      const headerTop = 22;
      drawCodeLensLogo(doc, marginX, headerTop);

      const brandTitle = truncateText(seller.businessName || 'CodeLens', 40);
      doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(15)
        .text(brandTitle, marginX + 36, headerTop + 1, { width: 225, lineBreak: false });
      if (brandTitle === 'CodeLens') {
        const dotX = marginX + 36 + doc.widthOfString('CodeLens') + 0.5;
        doc.fillColor(PALETTE.accent).text('.', dotX, headerTop + 1, { lineBreak: false });
      }
      doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(7.5)
        .text('LEARN / DEBUG / SHIP', marginX + 36, headerTop + 18, { width: 225, lineBreak: false });

      let sellerY = headerTop + 34;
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

      doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8);
      for (const line of sellerLines) {
        const h = doc.heightOfString(line, { width: 268 });
        doc.text(line, marginX, sellerY, { width: 268 });
        sellerY += h + 2;
      }

      // Right header column
      doc.fillColor(PALETTE.accent).font('Helvetica-Bold').fontSize(15)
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
        doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(8.2)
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
      doc.roundedRect(leftCardX, cardsTop, colW, cardH, 6).fillAndStroke(PALETTE.panel, PALETTE.border);
      doc.roundedRect(rightCardX, cardsTop, colW, cardH, 6).fillAndStroke(PALETTE.panel, PALETTE.border);

      // Render left card content
      let curLeftY = cardsTop + 9;
      doc.fillColor(PALETTE.accent).font('Helvetica-Bold').fontSize(7.5)
        .text('BILLED TO', leftCardX + 11, curLeftY, { width: colW - 22, lineBreak: false });
      curLeftY += 12;

      doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(9.5);
      const bNameH = doc.heightOfString(buyerName, { width: colW - 22 });
      doc.text(buyerName, leftCardX + 11, curLeftY, { width: colW - 22 });
      curLeftY += bNameH + 2;

      doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8.2);
      const bEmailH = doc.heightOfString(buyerEmail, { width: colW - 22 });
      doc.text(buyerEmail, leftCardX + 11, curLeftY, { width: colW - 22 });
      curLeftY += bEmailH + 2;

      if (buyerAddress) {
        const bAddrH = doc.heightOfString(buyerAddress, { width: colW - 22 });
        doc.fillColor(PALETTE.muted).text(buyerAddress, leftCardX + 11, curLeftY, { width: colW - 22 });
        curLeftY += bAddrH + 2;
      }
      if (tax.placeOfSupply && isTaxInvoice) {
        doc.fillColor(PALETTE.muted).text(`Place of Supply: ${truncateText(tax.placeOfSupply, 36)}`, leftCardX + 11, curLeftY, { width: colW - 22, lineBreak: false });
        curLeftY += 12;
      }
      if (buyerGstin) {
        doc.fillColor(PALETTE.value).text(`Customer GSTIN: ${buyerGstin}`, leftCardX + 11, curLeftY, { width: colW - 22, lineBreak: false });
      }

      // Render right card content
      let curRightY = cardsTop + 9;
      doc.fillColor(PALETTE.accent).font('Helvetica-Bold').fontSize(7.5)
        .text('PAYMENT DETAILS', rightCardX + 11, curRightY, { width: colW - 22, lineBreak: false });
      curRightY += 12;

      for (const [k, v] of paymentInfoRows) {
        doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8)
          .text(k, rightCardX + 11, curRightY, { width: 64, lineBreak: false });
        doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(8)
          .text(v, rightCardX + 78, curRightY, { width: colW - 89, align: 'right', lineBreak: false });
        curRightY += 13;
      }

      // 4. Line Items Table
      let tableY = cardsTop + cardH + 14;
      const drawTableHeader = (yPos) => {
        doc.roundedRect(marginX, yPos, contentW, 22, 4).fillAndStroke(PALETTE.surface, PALETTE.border);
        doc.fillColor(PALETTE.value).font('Helvetica-Bold').fontSize(7.8);
        doc.text('DESCRIPTION', marginX + 10, yPos + 7, { width: 215, lineBreak: false });
        doc.text('PLAN / CYCLE', marginX + 230, yPos + 7, { width: 95, lineBreak: false });
        doc.text(isTaxInvoice ? 'SAC' : 'UNIT', marginX + 330, yPos + 7, { width: 52, lineBreak: false });
        doc.text('QTY', marginX + 385, yPos + 7, { width: 35, align: 'right', lineBreak: false });
        doc.text('AMOUNT', rightEdge - 105, yPos + 7, { width: 95, align: 'right', lineBreak: false });
        return yPos + 22;
      };

      let rowY = drawTableHeader(tableY);
      const items = Array.isArray(invoice.lineItems) && invoice.lineItems.length > 0
        ? invoice.lineItems
        : [{
          description: `${invoice.planSnapshot?.name || 'CodeLens Subscription'} (${invoice.planSnapshot?.interval || 'monthly'})`,
          planName: invoice.planSnapshot?.name || 'CodeLens Plan',
          quantity: 1,
          amountMinor: invoice.subtotalMinor ?? invoice.totalMinor
        }];

      const planLabel = `${truncateText(invoice.planSnapshot?.name || 'CodeLens Plan', 22)} (${cleanText(invoice.planSnapshot?.interval || 'monthly')})`;

      items.forEach((item, idx) => {
        const desc = truncateText(item.description || 'Subscription Charge', 130);
        doc.font('Helvetica').fontSize(8.6);
        const descH = doc.heightOfString(desc, { width: 212 });
        const rowH = Math.max(26, descH + 12);

        // Only paginate if many items actually approach the bottom margin
        if (rowY + rowH > safeContentBottomY - 190) {
          doc.addPage();
          paintDarkPageBase(doc, pageW, pageH);
          rowY = drawTableHeader(marginTop + 6);
        }

        if (idx % 2 === 1) {
          doc.rect(marginX, rowY, contentW, rowH).fill(PALETTE.panel);
        }
        doc.moveTo(marginX, rowY + rowH).lineTo(rightEdge, rowY + rowH).lineWidth(0.5).stroke(PALETTE.border);

        const textTop = rowY + 7;
        doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(8.6)
          .text(desc, marginX + 10, textTop, { width: 212 });
        doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8.2)
          .text(item.planName ? truncateText(`${item.planName}`, 28) : planLabel, marginX + 230, textTop, { width: 95, lineBreak: false });
        doc.text(item.sacCode || (isTaxInvoice ? (tax.sacCode || '998314') : 'Sub'), marginX + 330, textTop, { width: 52, lineBreak: false });
        doc.text(String(item.quantity ?? 1), marginX + 385, textTop, { width: 35, align: 'right', lineBreak: false });
        doc.fillColor(PALETTE.value).font('Helvetica-Bold').fontSize(8.6)
          .text(formatPdfMoney(item.amountMinor, currency), rightEdge - 105, textTop, { width: 95, align: 'right', lineBreak: false });

        rowY += rowH;
      });

      // 5. Totals + Tax & Jurisdiction Summary section
      let summaryTop = rowY + 14;

      // Build financial summary rows dynamically
      const totalRows = [];
      const grossSubtotal = invoice.subtotalMinor ?? tax.grossSubtotalMinor ?? tax.subtotalMinor ?? invoice.totalMinor;
      const discountMinor = invoice.discountMinor ?? tax.discountMinor ?? 0;
      const taxableMinor = invoice.taxableMinor ?? tax.taxableMinor ?? (grossSubtotal - discountMinor);

      totalRows.push({ label: 'Subtotal', value: formatPdfMoney(grossSubtotal, currency) });
      if (discountMinor > 0) {
        totalRows.push({ label: 'Discount', value: `-${formatPdfMoney(discountMinor, currency)}` });
        totalRows.push({ label: 'Taxable Value', value: formatPdfMoney(taxableMinor, currency) });
      }
      if (tax.taxApplied && !isCreditNote) {
        if (tax.regime === 'CGST_SGST') {
          totalRows.push({ label: `CGST (${tax.cgstRate}%)`, value: formatPdfMoney(tax.cgstMinor, currency) });
          totalRows.push({ label: `SGST (${tax.sgstRate}%)`, value: formatPdfMoney(tax.sgstMinor, currency) });
        } else if (tax.regime === 'IGST') {
          totalRows.push({ label: `IGST (${tax.igstRate}%)`, value: formatPdfMoney(tax.igstMinor, currency) });
        } else {
          totalRows.push({ label: `Tax (${tax.ratePercent || 0}%)`, value: formatPdfMoney(tax.totalTaxMinor, currency) });
        }
        if ((tax.cessMinor || 0) > 0) {
          totalRows.push({ label: `Cess (${tax.cessPercent}%)`, value: formatPdfMoney(tax.cessMinor, currency) });
        }
        totalRows.push({ label: 'Total Tax', value: formatPdfMoney(tax.totalTaxMinor || 0, currency) });
      } else if (!isCreditNote) {
        totalRows.push({
          label: tax.regime === 'EXPORT_ZERO_RATED' ? 'Tax (Zero-Rated Export)' : 'Tax (GST N/A)',
          value: formatPdfMoney(0, currency)
        });
      }

      const totalBlockH = totalRows.length * 16 + 60;
      if (summaryTop + totalBlockH > safeContentBottomY - 82) {
        doc.addPage();
        paintDarkPageBase(doc, pageW, pageH);
        summaryTop = marginTop + 12;
      }

      // Left note card: Tax compliance & Terms
      const notesX = marginX;
      const notesW = 256;
      const taxNoteText = cleanText(
        tax.taxNote || (isCreditNote ? 'Credit note issued against verified refund.' : 'No GST applied. Issued as a payment receipt.')
      );
      const termsText = cleanText(
        seller.invoiceTerms || 'Subscription fee covers the active CodeLens plan period shown above.'
      );
      doc.font('Helvetica').fontSize(7.8);
      const taxNoteH = doc.heightOfString(taxNoteText, { width: notesW - 20 });
      const termsH = doc.heightOfString(termsText, { width: notesW - 20 });
      const notesBoxH = Math.max(82, 34 + taxNoteH + termsH + 10);

      doc.roundedRect(notesX, summaryTop, notesW, notesBoxH, 6).fillAndStroke(PALETTE.panel, PALETTE.border);
      let ny = summaryTop + 9;
      doc.fillColor(PALETTE.accent).font('Helvetica-Bold').fontSize(7.5)
        .text('TAX & BILLING NOTES', notesX + 10, ny, { width: notesW - 20, lineBreak: false });
      ny += 12;
      doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(7.8)
        .text(taxNoteText, notesX + 10, ny, { width: notesW - 20 });
      ny += taxNoteH + 5;
      doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(7.6)
        .text(termsText, notesX + 10, ny, { width: notesW - 20 });

      // Right Totals Panel
      const totalsX = marginX + notesW + 18;
      const totalsW = rightEdge - totalsX; // ~249pt
      let ty = summaryTop + 2;

      for (const row of totalRows) {
        doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8.5)
          .text(row.label, totalsX, ty, { width: 135, lineBreak: false });
        doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(8.5)
          .text(row.value, rightEdge - 110, ty, { width: 110, align: 'right', lineBreak: false });
        ty += 16;
      }

      ty += 4;
      // Highlighted Grand Total bar (CodeLens accent orange with dark ink)
      doc.roundedRect(totalsX, ty, totalsW, 26, 5).fill(PALETTE.accent);
      doc.fillColor(PALETTE.ground).font('Helvetica-Bold').fontSize(9.5)
        .text(isCreditNote ? 'Credit Note Total' : 'Grand Total', totalsX + 10, ty + 7.5, { width: 120, lineBreak: false });
      doc.text(formatPdfMoney(invoice.totalMinor, currency), rightEdge - 122, ty + 7.5, { width: 112, align: 'right', lineBreak: false });
      ty += 30;

      // Paid / Balance Due sub-bar
      const isPaid = String(invoice.status || '').toUpperCase() === 'PAID';
      const paidStripBg = isPaid ? PALETTE.accentSoft : PALETTE.panel;
      const paidStripFg = isPaid ? PALETTE.value : PALETTE.muted;
      const paidAmount = isPaid ? invoice.totalMinor : 0;
      const balanceDue = isPaid ? 0 : (isCreditNote ? 0 : invoice.totalMinor);
      doc.roundedRect(totalsX, ty, totalsW, 20, 4).fillAndStroke(paidStripBg, PALETTE.border);
      doc.fillColor(paidStripFg).font('Helvetica-Bold').fontSize(7.8)
        .text(`Amount Paid: ${formatPdfMoney(paidAmount, currency)}`, totalsX + 8, ty + 6, { width: 125, lineBreak: false });
      doc.text(`Balance Due: ${formatPdfMoney(balanceDue, currency)}`, rightEdge - 118, ty + 6, { width: 110, align: 'right', lineBreak: false });

      const summaryBottom = Math.max(summaryTop + notesBoxH, ty + 20);

      // 6. Professional Closing Appreciation & Support Banner (strictly inside printable zone)
      const thanksTop = summaryBottom + 18;
      const thanksBody =
        'Thank you for choosing CodeLens! We appreciate your trust in our platform and are committed to helping you write, analyze, and understand code more effectively. If you have any questions regarding this invoice or your subscription, please reach out to us anytime.';
      doc.font('Helvetica').fontSize(8);
      const thanksBodyH = doc.heightOfString(thanksBody, { width: contentW - 28 });
      const supportEmail = cleanText(seller.supportEmail || 'codelens044@gmail.com');
      const websiteUrl = cleanText(seller.websiteUrl);
      const thanksBoxH = 26 + thanksBodyH + 22;

      let renderThanksY = thanksTop;
      if (renderThanksY + thanksBoxH > safeContentBottomY) {
        doc.addPage();
        paintDarkPageBase(doc, pageW, pageH);
        renderThanksY = marginTop + 12;
      }

      doc.roundedRect(marginX, renderThanksY, contentW, thanksBoxH, 6).fillAndStroke(PALETTE.panel, PALETTE.border);
      doc.rect(marginX, renderThanksY, 3.5, thanksBoxH).fill(PALETTE.accent);

      doc.fillColor(PALETTE.ink).font('Helvetica-Bold').fontSize(9.2)
        .text('Thank you for subscribing to CodeLens!', marginX + 14, renderThanksY + 9, { width: contentW - 28, lineBreak: false });
      doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(8)
        .text(thanksBody, marginX + 14, renderThanksY + 23, { width: contentW - 28 });

      const contactLineY = renderThanksY + 23 + thanksBodyH + 6;
      const contactInfo = websiteUrl
        ? `Support: ${supportEmail}   |   Website: ${websiteUrl}   |   Need help? Our support team is here for you.`
        : `Support: ${supportEmail}   |   Need help? Our support team is here for you.`;
      doc.fillColor(PALETTE.accent).font('Helvetica-Bold').fontSize(7.8)
        .text(contactInfo, marginX + 14, contactLineY, { width: contentW - 28, lineBreak: false });

      // 7. Stamp crisp single-line footer strictly above bottom margin on every page
      const pageRange = doc.bufferedPageRange();
      for (let i = pageRange.start; i < pageRange.start + pageRange.count; i++) {
        doc.switchToPage(i);
        const footerLineY = pageH - marginBottom - 18; // ~795.89pt - 18? Wait: 841.89 - 28 - 18 = 795.89pt, well inside 813.89pt!
        doc.moveTo(marginX, footerLineY - 6).lineTo(rightEdge, footerLineY - 6).lineWidth(0.5).stroke(PALETTE.border);
        doc.fillColor(PALETTE.muted).font('Helvetica').fontSize(7.5).text(
          `${seller.businessLegalName || 'CodeLens'}  ·  System-generated document (${invoice.invoiceNumber})  ·  Page ${i + 1} of ${pageRange.count}`,
          marginX,
          footerLineY,
          { width: contentW, align: 'center', lineBreak: false }
        );
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

export function resolveSafeInvoicePdfPath(fileName, storageDir = getBillingConfig().invoice.storageDir) {
  const safeName = path.basename(String(fileName || ''));
  if (!safeName || !safeName.endsWith('.pdf') || safeName !== fileName) {
    return null;
  }
  const baseDir = path.resolve(storageDir);
  const fullPath = path.resolve(baseDir, safeName);
  if (!fullPath.startsWith(baseDir + path.sep)) {
    return null;
  }
  return fullPath;
}

export async function saveInvoicePdfFile(invoice, storageDir = getBillingConfig().invoice.storageDir) {
  const buffer = await renderInvoicePdfBuffer(invoice);
  const safeName = `${invoice.invoiceNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
  const baseDir = path.resolve(storageDir);
  await mkdir(baseDir, { recursive: true });
  const fullPath = path.join(baseDir, safeName);
  await writeFile(fullPath, buffer, { mode: 0o600 });
  return { fileName: safeName, fullPath, buffer };
}

export async function loadOrRenderInvoicePdf(invoice, storageDir = getBillingConfig().invoice.storageDir) {
  if (invoice.pdfFileName) {
    const safePath = resolveSafeInvoicePdfPath(invoice.pdfFileName, storageDir);
    if (safePath && fs.existsSync(safePath)) {
      return readFile(safePath);
    }
  }
  return renderInvoicePdfBuffer(invoice);
}

export default {
  formatMoney,
  formatPdfMoney,
  renderInvoicePdfBuffer,
  resolveSafeInvoicePdfPath,
  saveInvoicePdfFile,
  loadOrRenderInvoicePdf
};

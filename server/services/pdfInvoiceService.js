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


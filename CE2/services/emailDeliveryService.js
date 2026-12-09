import { randomUUID } from 'node:crypto';
import { getBillingConfig } from '../config/billingConfig.js';
import { getAccount, saasStore } from '../models/index.js';
import { getTransporter, getFormattedFromHeader } from '../email.js';
import { formatMoney, loadOrRenderInvoicePdf } from './pdfInvoiceService.js';
import { getAuthorizedInvoice } from './invoiceService.js';

const RETRY_DELAYS_MS = [5000, 30000, 120000, 600000];
const ALLOWED_SEND_STATUSES = new Set(['PAID', 'REFUNDED', 'CREDIT_NOTE_ISSUED']);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isLocalUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(String(url || '').trim());
}

/**
 * Builds the transactional invoice email in the CodeLens dark theme (#07090e / #10141c / #ff951f).
 */
export function buildInvoiceEmailContent({ invoice, appUrl = '', websiteUrl = '', supportEmail = 'codelens044@gmail.com', production = process.env.NODE_ENV === 'production' }) {
  const safeAppUrl = String(appUrl || '').replace(/\/+$/, '');
  const safeWebsiteUrl = String(websiteUrl || safeAppUrl || '').replace(/\/+$/, '');
  const showBillingLink = Boolean(safeAppUrl && (!production || (!isLocalUrl(safeAppUrl) && safeAppUrl.startsWith('https://'))));
  const showWebsiteLink = Boolean(safeWebsiteUrl && (!production || (!isLocalUrl(safeWebsiteUrl) && safeWebsiteUrl.startsWith('https://'))));
  const billingUrl = showBillingLink ? `${safeAppUrl}/#subscription` : '';

  const amountFormatted = formatMoney(invoice.totalMinor, invoice.currency);
  const subtotalFormatted = formatMoney(invoice.subtotalMinor ?? invoice.totalMinor, invoice.currency);
  const taxMinor = Number(invoice.taxBreakdown?.totalTaxMinor || 0);
  const taxFormatted = formatMoney(taxMinor, invoice.currency);
  const startDate = invoice.billingPeriodStart ? new Date(invoice.billingPeriodStart).toISOString().slice(0, 10) : 'N/A';
  const endDate = invoice.billingPeriodEnd ? new Date(invoice.billingPeriodEnd).toISOString().slice(0, 10) : 'N/A';
  const issueDate = invoice.issuedAt ? new Date(invoice.issuedAt).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  const buyerName = invoice.buyerSnapshot?.name || 'Customer';
  const planName = invoice.planSnapshot?.name || 'CodeLens Pro';
  const taxLabel = invoice.taxBreakdown?.taxApplied
    ? `${invoice.taxBreakdown.regime === 'IGST' ? 'IGST' : invoice.taxBreakdown.regime === 'CGST_SGST' ? 'CGST + SGST' : 'Tax'} (${invoice.taxBreakdown.ratePercent || 0}%)`
    : 'Tax (GST N/A)';

  const subject = `Your CodeLens Invoice — ${invoice.invoiceNumber}`;
  const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#ff951f" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:0 auto;"><line x1="6" y1="3" x2="6" y2="15"></line><circle cx="18" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><path d="M18 9a9 9 0 0 1-9 9"></path></svg>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background:#07090e;color:#f4f5f7;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#10141c;border:1px solid #303139;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="background:#07090e;padding:20px 28px;border-bottom:3px solid #ff951f;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td valign="middle">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td width="40" height="40" align="center" valign="middle" style="width:40px;height:40px;background:#10141c;border:1.5px solid #ff951f;border-radius:6px;text-align:center;vertical-align:middle;">
                    ${logoSvg}
                  </td>
                  <td style="padding-left:12px;vertical-align:middle;">
                    <div style="font-size:20px;font-weight:700;color:#f4f5f7;letter-spacing:-0.03em;line-height:1.1;">CodeLens<span style="color:#ff951f;">.</span></div>
                    <div style="font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9px;letter-spacing:2px;color:#c9ced8;margin-top:4px;text-transform:uppercase;">LEARN / DEBUG / SHIP</div>
                  </td>
                </tr>
              </table>
            </td>
            <td align="right" valign="middle">
              <span style="display:inline-block;padding:5px 10px;border-radius:999px;background:rgba(255,149,31,0.12);border:1px solid rgba(255,149,31,0.35);font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:700;color:#ff951f;text-transform:uppercase;letter-spacing:0.06em;">Billing Invoice</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <p style="margin:0 0 12px;font-size:16px;font-weight:700;color:#f4f5f7;">Hello ${escapeHtml(buyerName)},</p>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.65;color:#c9ced8;">
          Thank you for subscribing to CodeLens! Please find attached your invoice for your <strong style="color:#f4f5f7;">${escapeHtml(planName)}</strong> subscription.
        </p>

        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#101522;border:1px solid #303139;border-radius:8px;padding:16px;margin:0 0 20px;font-size:13px;color:#c9ced8;">
          <tr>
            <td style="padding:6px 0;color:#c9ced8;">Invoice Number</td>
            <td align="right" style="padding:6px 0;font-weight:700;color:#f4f5f7;">${escapeHtml(invoice.invoiceNumber)}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#c9ced8;">Issue Date</td>
            <td align="right" style="padding:6px 0;color:#f4f5f7;">${escapeHtml(issueDate)}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#c9ced8;">Plan</td>
            <td align="right" style="padding:6px 0;color:#f4f5f7;">${escapeHtml(planName)}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#c9ced8;">Subscription Period</td>
            <td align="right" style="padding:6px 0;color:#f4f5f7;">${escapeHtml(startDate)} to ${escapeHtml(endDate)}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#c9ced8;">Subtotal</td>
            <td align="right" style="padding:6px 0;color:#f4f5f7;">${escapeHtml(subtotalFormatted)}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#c9ced8;">${escapeHtml(taxLabel)}</td>
            <td align="right" style="padding:6px 0;color:#f4f5f7;">${escapeHtml(taxFormatted)}</td>
          </tr>
          <tr>
            <td style="padding:10px 0 6px;border-top:1px solid #303139;font-weight:700;color:#f4f5f7;">Amount Paid</td>
            <td align="right" style="padding:10px 0 6px;border-top:1px solid #303139;font-size:15px;font-weight:800;color:#ff951f;">${escapeHtml(amountFormatted)}</td>
          </tr>
          <tr>
            <td style="padding:5px 0;color:#c9ced8;">Razorpay Payment Ref</td>
            <td align="right" style="padding:5px 0;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#edcd8c;">${escapeHtml(invoice.razorpayPaymentId || invoice.paymentReference || invoice.orderId)}</td>
          </tr>
        </table>

        <p style="margin:0 0 18px;font-size:13px;line-height:1.6;color:#c9ced8;">
          Your one-page A4 PDF invoice is attached to this email.${showBillingLink ? ' You can also access and download your invoices anytime in your Billing History dashboard.' : ''}
        </p>

        ${showBillingLink ? `<p style="margin:0 0 22px;"><a href="${escapeHtml(billingUrl)}" style="display:inline-block;background:#ff951f;color:#07090e;text-decoration:none;font-size:13px;font-weight:700;padding:11px 20px;border-radius:40px;">Open Billing History</a></p>` : ''}

        <div style="background:#101522;border:1px solid #303139;border-left:4px solid #ff951f;padding:14px 16px;border-radius:6px;margin:0 0 18px;">
          <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#f4f5f7;">Thank you for choosing CodeLens!</p>
          <p style="margin:0;font-size:12.5px;line-height:1.55;color:#c9ced8;">We appreciate your trust in our platform and are committed to helping you write, analyze, and understand code more effectively.</p>
        </div>

        <p style="margin:0;padding-top:14px;border-top:1px solid #303139;font-size:12px;line-height:1.6;color:#c9ced8;">
          Need help? Our support team is here for you at <a href="mailto:${escapeHtml(supportEmail)}" style="color:#ff951f;font-weight:600;text-decoration:none;">${escapeHtml(supportEmail)}</a>${showWebsiteLink ? ` · <a href="${escapeHtml(safeWebsiteUrl)}" style="color:#ff951f;text-decoration:none;">${escapeHtml(safeWebsiteUrl)}</a>` : ''}.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `Hello ${buyerName},`,
    '',
    `Thank you for subscribing to CodeLens! Please find attached your invoice for your ${planName} subscription.`,
    '',
    `Invoice Number: ${invoice.invoiceNumber}`,
    `Issue Date: ${issueDate}`,
    `Plan: ${planName}`,
    `Subscription Period: ${startDate} to ${endDate}`,
    `Subtotal: ${subtotalFormatted}`,
    `${taxLabel}: ${taxFormatted}`,
    `Amount Paid: ${amountFormatted}`,
    `Payment Reference: ${invoice.razorpayPaymentId || invoice.paymentReference || invoice.orderId}`,
    '',
    showBillingLink ? `Access Billing History: ${billingUrl}` : '',
    `Support: ${supportEmail}`,
    showWebsiteLink ? `Website: ${safeWebsiteUrl}` : '',
    'Need help? Our support team is here for you.'
  ].filter(Boolean).join('\n');

  return { subject, html, text };
}

async function attemptSend({ recipient, subject, html, text, attachments = [], transportOverride = null }) {
  const transporter = transportOverride || getTransporter();
  const from = getFormattedFromHeader(process.env.EMAIL_FROM);

  if (transporter && (transportOverride || process.env.NODE_ENV !== 'test')) {
    const info = await transporter.sendMail({
      from,
      to: recipient,
      subject,
      html,
      text,
      attachments
    });
    return { ok: true, mode: 'smtp', messageId: info?.messageId || `msg-${randomUUID()}` };
  }

  return { ok: true, mode: 'dev-simulated', messageId: `dev-${randomUUID()}` };
}

async function dispatchAndRecordInvoiceEmail({
  accountId,
  recipient,
  invoice,
  pdfBuffer,
  templateType,
  transportOverride = null,
  env = process.env
}) {
  const billingCfg = getBillingConfig(env);
  const { subject, html, text } = buildInvoiceEmailContent({
    invoice,
    appUrl: billingCfg.appUrl,
    websiteUrl: billingCfg.invoice.websiteUrl,
    supportEmail: billingCfg.invoice.supportEmail,
    production: billingCfg.production
  });

  const pdfData = pdfBuffer || (await loadOrRenderInvoicePdf(invoice, billingCfg.invoice.storageDir));
  const safeFileName = `${String(invoice.invoiceNumber || 'codelens-invoice').replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;

  const log = await saasStore.createEmailDeliveryLog({
    accountId,
    recipient,
    templateType,
    relatedEntityId: invoice.invoiceNumber,
    status: 'queued',
    attempts: 0,
    maxAttempts: 4,
    payloadMeta: {
      invoiceNumber: invoice.invoiceNumber,
      orderId: invoice.orderId,
      subject
    }
  });

  try {
    const res = await attemptSend({
      recipient,
      subject,
      html,
      text,
      attachments: [
        {
          filename: safeFileName,
          content: pdfData,
          contentType: 'application/pdf'
        }
      ],
      transportOverride
    });

    const sentAt = new Date();
    const updated = await saasStore.updateEmailDeliveryLog(log.logId, {
      status: 'sent',
      attempts: 1,
      messageId: res.messageId,
      mode: res.mode,
      lastError: null,
      nextRetryAt: null
    });
    await saasStore.updateInvoiceEmailStatus(invoice.invoiceNumber, {
      emailDeliveryStatus: 'sent',
      emailSentAt: sentAt,
      lastEmailError: null
    });
    return { sent: true, mode: res.mode, log: updated, emailSentAt: sentAt.toISOString() };
  } catch (err) {
    const nextRetryAt = new Date(Date.now() + RETRY_DELAYS_MS[0]);
    const updated = await saasStore.updateEmailDeliveryLog(log.logId, {
      status: 'retrying',
      attempts: 1,
      lastError: err.message,
      nextRetryAt
    });
    await saasStore.updateInvoiceEmailStatus(invoice.invoiceNumber, {
      emailDeliveryStatus: 'retrying',
      lastEmailError: err.message
    });
    return { sent: false, error: err.message, log: updated };
  }
}

/**
 * Dispatches payment confirmation & invoice email with persistent EmailDeliveryLog and deduplication.
 */
export async function sendInvoiceConfirmationEmail({
  account,
  invoice,
  pdfBuffer = null,
  transportOverride = null,
  env = process.env
}) {
  if (!invoice || !ALLOWED_SEND_STATUSES.has(invoice.status)) {
    return { skipped: true, reason: 'Invoice is not verified/paid.' };
  }

  const recipient = account?.email || invoice?.buyerSnapshot?.email;
  if (!recipient) {
    await saasStore.updateInvoiceEmailStatus(invoice.invoiceNumber, {
      emailDeliveryStatus: 'skipped',
      lastEmailError: 'No verified recipient email on account.'
    });
    return { skipped: true, reason: 'No verified recipient email on account.' };
  }

  // Prevent duplicate confirmation emails if already sent for this invoice
  const existingLogs = await saasStore.listEmailDeliveryLogs({ accountId: account?._id || invoice.accountId, limit: 30 });
  const alreadySent = existingLogs.find(
    l => l.templateType === 'invoice_confirmation' && l.relatedEntityId === invoice.invoiceNumber && l.status === 'sent'
  );
  if (alreadySent) {
    return { skipped: true, deduplicated: true, reason: 'already_sent', log: alreadySent };
  }

  return dispatchAndRecordInvoiceEmail({
    accountId: account?._id || invoice.accountId,
    recipient,
    invoice,
    pdfBuffer,
    templateType: 'invoice_confirmation',
    transportOverride,
    env
  });
}

/**
 * Explicitly resends an already-issued verified invoice PDF to the authenticated customer's email.
 * Never generates a duplicate InvoiceRecord; applies cooldown protection against abuse.
 */
export async function resendInvoiceEmail({
  invoiceNumber,
  accountId,
  cooldownMs = 15000,
  transportOverride = null,
  env = process.env
}) {
  const invoice = await getAuthorizedInvoice(invoiceNumber, accountId);

  if (!ALLOWED_SEND_STATUSES.has(invoice.status)) {
    throw Object.assign(new Error('Only verified paid or refunded invoices can be emailed.'), {
      status: 400,
      code: 'INVOICE_NOT_SENDABLE'
    });
  }

  const account = await getAccount(accountId);
  const recipient = account?.email || invoice.buyerSnapshot?.email;
  if (!recipient) {
    throw Object.assign(new Error('No registered email address is linked to this account.'), {
      status: 400,
      code: 'RECIPIENT_EMAIL_MISSING'
    });
  }

  if (cooldownMs > 0) {
    const recentLogs = await saasStore.listEmailDeliveryLogs({ accountId, limit: 20 });
    const nowMs = Date.now();
    const recentResend = recentLogs.find(l =>
      l.templateType === 'invoice_resend' &&
      l.relatedEntityId === invoice.invoiceNumber &&
      l.createdAt &&
      nowMs - new Date(l.createdAt).getTime() < cooldownMs
    );
    if (recentResend) {
      const waitSec = Math.max(1, Math.ceil((cooldownMs - (nowMs - new Date(recentResend.createdAt).getTime())) / 1000));
      throw Object.assign(new Error(`Please wait ${waitSec}s before resending this invoice again.`), {
        status: 429,
        code: 'RESEND_COOLDOWN'
      });
    }
  }

  const result = await dispatchAndRecordInvoiceEmail({
    accountId,
    recipient,
    invoice,
    pdfBuffer: null,
    templateType: 'invoice_resend',
    transportOverride,
    env
  });

  return {
    sent: result.sent,
    invoiceNumber: invoice.invoiceNumber,
    recipient,
    deliveryStatus: result.sent ? 'sent' : 'retrying',
    emailSentAt: result.emailSentAt || null,
    mode: result.mode || result.log?.mode || null,
    error: result.error || null,
    log: result.log
  };
}

export async function retryPendingInvoiceEmails({ transportOverride = null, env = process.env } = {}) {
  const retryable = await saasStore.listRetryableEmailLogs(new Date());
  const billingCfg = getBillingConfig(env);
  const results = [];

  for (const log of retryable) {
    const invoiceNumber = log.payloadMeta?.invoiceNumber || log.relatedEntityId;
    const invoice = invoiceNumber ? await saasStore.getInvoiceByNumber(invoiceNumber) : null;
    if (!invoice || !ALLOWED_SEND_STATUSES.has(invoice.status)) {
      await saasStore.updateEmailDeliveryLog(log.logId, { status: 'failed', lastError: 'Invoice record missing or invalid status' });
      results.push({ logId: log.logId, status: 'failed' });
      continue;
    }

    const nextAttempt = (log.attempts || 0) + 1;
    try {
      const { subject, html, text } = buildInvoiceEmailContent({
        invoice,
        appUrl: billingCfg.appUrl,
        websiteUrl: billingCfg.invoice.websiteUrl,
        supportEmail: billingCfg.invoice.supportEmail,
        production: billingCfg.production
      });
      const pdfData = await loadOrRenderInvoicePdf(invoice, billingCfg.invoice.storageDir);
      const res = await attemptSend({
        recipient: log.recipient,
        subject,
        html,
        text,
        attachments: [{ filename: `${invoice.invoiceNumber}.pdf`, content: pdfData, contentType: 'application/pdf' }],
        transportOverride
      });
      const sentAt = new Date();
      await saasStore.updateEmailDeliveryLog(log.logId, {
        status: 'sent',
        attempts: nextAttempt,
        messageId: res.messageId,
        mode: res.mode,
        lastError: null,
        nextRetryAt: null
      });
      await saasStore.updateInvoiceEmailStatus(invoice.invoiceNumber, {
        emailDeliveryStatus: 'sent',
        emailSentAt: sentAt,
        lastEmailError: null
      });
      results.push({ logId: log.logId, status: 'sent', attempt: nextAttempt });
    } catch (err) {
      const exhausted = nextAttempt >= (log.maxAttempts || 4);
      const delay = RETRY_DELAYS_MS[Math.min(nextAttempt - 1, RETRY_DELAYS_MS.length - 1)];
      const status = exhausted ? 'failed' : 'retrying';
      await saasStore.updateEmailDeliveryLog(log.logId, {
        status,
        attempts: nextAttempt,
        lastError: err.message,
        nextRetryAt: exhausted ? null : new Date(Date.now() + delay)
      });
      await saasStore.updateInvoiceEmailStatus(invoice.invoiceNumber, {
        emailDeliveryStatus: status,
        lastEmailError: err.message
      });
      results.push({ logId: log.logId, status, attempt: nextAttempt });
    }
  }

  return results;
}

export default {
  buildInvoiceEmailContent,
  sendInvoiceConfirmationEmail,
  resendInvoiceEmail,
  retryPendingInvoiceEmails
};

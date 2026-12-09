import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, AlertCircle, Download, RefreshCw, ArrowLeft, ShieldAlert, Mail } from 'lucide-react';
import { api } from '../api.js';
import { Brand, Button, PageHeading } from '../components.jsx';

function formatMoney(amountMinor, currency = 'INR') {
  const value = Number(amountMinor || 0) / 100;
  try {
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

const MAX_POLL_ATTEMPTS = 10;
const POLL_INTERVAL_MS = 2500;

export default function PaymentResult({ account, notify, navigate, refresh }) {
  const params = new URLSearchParams(location.search);
  const orderId = params.get('orderId') || sessionStorage.getItem('codelens_last_order_id') || '';
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(Boolean(orderId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [resending, setResending] = useState(false);
  const [pollingTimedOut, setPollingTimedOut] = useState(false);

  const pollTimerRef = useRef(null);
  const pollCountRef = useRef(0);
  const isFetchingRef = useRef(false);

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const fetchOrder = useCallback(async (syncGateway = true, isPoll = false) => {
    if (!orderId || isFetchingRef.current) return null;
    isFetchingRef.current = true;
    if (!isPoll) setLoading(true);
    setError('');
    try {
      const endpoint = `/payments/status/${encodeURIComponent(orderId)}?sync=${syncGateway ? '1' : '0'}`;
      const res = await api(endpoint);
      setData(res);
      if (res.order?.status === 'SUCCESS') {
        clearPoll();
        await refresh();
      }
      return res;
    } catch (e) {
      if (!isPoll) setError(e.message);
      return null;
    } finally {
      isFetchingRef.current = false;
      if (!isPoll) setLoading(false);
    }
  }, [orderId, refresh, clearPoll]);

  useEffect(() => {
    clearPoll();
    pollCountRef.current = 0;
    setPollingTimedOut(false);
    if (!orderId) return undefined;

    let cancelled = false;
    sessionStorage.setItem('codelens_last_order_id', orderId);

    const scheduleNext = () => {
      if (cancelled) return;
      if (pollCountRef.current >= MAX_POLL_ATTEMPTS) {
        setPollingTimedOut(true);
        return;
      }
      pollTimerRef.current = setTimeout(async () => {
        if (cancelled) return;
        pollCountRef.current += 1;
        const res = await fetchOrder(true, true);
        const st = res?.order?.status;
        if (!cancelled && (st === 'PENDING' || st === 'PROCESSING')) {
          scheduleNext();
        }
      }, POLL_INTERVAL_MS);
    };

    fetchOrder(true, false).then((res) => {
      const st = res?.order?.status;
      if (!cancelled && (st === 'PENDING' || st === 'PROCESSING')) {
        scheduleNext();
      }
    });

    return () => {
      cancelled = true;
      clearPoll();
    };
  }, [orderId, fetchOrder, clearPoll]);

  const cancelPending = async () => {
    clearPoll();
    setBusy(true);
    try {
      const res = await api(`/billing/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
      setData(prev => ({ ...prev, order: res.order }));
      notify('Checkout order cancelled.', 'info');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const resendInvoice = async () => {
    const invNo = data?.invoice?.invoiceNumber;
    if (!invNo || resending) return;
    setResending(true);
    try {
      const res = await api(`/billing/invoices/${encodeURIComponent(invNo)}/resend`, { method: 'POST' });
      setData(prev => prev?.invoice ? {
        ...prev,
        invoice: { ...prev.invoice, emailDeliveryStatus: res.deliveryStatus || 'sent' }
      } : prev);
      if (res.sent) {
        notify(`Invoice PDF emailed to ${res.recipient}.`);
      } else {
        notify(res.error || 'Email delivery queued for retry.', 'info');
      }
    } catch (e) {
      notify(e.message || 'Unable to resend invoice email.', 'error');
    } finally {
      setResending(false);
    }
  };

  const order = data?.order;
  const invoice = data?.invoice;
  const status = order?.status || 'UNKNOWN';
  const displayAmountMinor = order?.amountInPaise ?? order?.amountMinor ?? 0;

  return (
    <>
      <PageHeading
        eyebrow="RAZORPAY CHECKOUT & VERIFICATION"
        title="Payment"
        accent="status."
        description="Subscriptions unlock strictly after cryptographic Razorpay signature verification or signed webhook confirmation."
      >
        <Button variant="secondary" icon={ArrowLeft} onClick={() => navigate('subscription')}>
          Back to Plans &amp; billing
        </Button>
      </PageHeading>

      {!orderId ? (
        <div className="card payment-result-card">
          <h3>No active checkout order selected</h3>
          <p className="muted">Start a subscription checkout from Plans &amp; billing to view Razorpay order status and invoices.</p>
          <Button onClick={() => navigate('subscription')}>Go to Plans &amp; billing</Button>
        </div>
      ) : loading && !order ? (
        <div className="card payment-result-card"><p>Checking payment status with server…</p></div>
      ) : error && !order ? (
        <div className="card payment-result-card">
          <p className="form-error" role="alert">{error}</p>
          <Button icon={RefreshCw} onClick={() => fetchOrder(true, false)}>Retry</Button>
        </div>
      ) : (
        <div className="card payment-result-card">
          <div className="payment-result-header">
            <span className={`icon-tile ${status === 'SUCCESS' ? 'mint' : ['FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDED'].includes(status) ? 'rose' : 'amber'}`}>
              {status === 'SUCCESS' ? <CheckCircle2 size={24} /> : status === 'PENDING' || status === 'PROCESSING' ? <Clock size={24} /> : <AlertCircle size={24} />}
            </span>
            <div>
              <span className="eyebrow">ORDER {order.orderId}</span>
              <h2>Status: {status}</h2>
              <p className="muted">
                {order.planSnapshot?.name || 'CodeLens Plan'} · {formatMoney(displayAmountMinor, order.currency)} · Provider: {order.provider === 'razorpay' ? `Razorpay (${account?.razorpayMode === 'live' ? 'Live' : 'Test Mode'})` : order.provider}
              </p>
            </div>
            <Button variant="secondary" icon={RefreshCw} busy={loading} onClick={() => fetchOrder(true, false)}>Refresh</Button>
          </div>

          {(status === 'PENDING' || status === 'PROCESSING' || status === 'CREATED') && (
            <div className="demo-billing-note">
              <ShieldAlert size={17} />
              <span>
                {pollingTimedOut
                  ? 'Still awaiting Razorpay payment confirmation. Click Refresh or return to Plans & billing to retry.'
                  : 'Waiting for Razorpay payment verification…'}
              </span>
              <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
                <Button variant="secondary" onClick={() => navigate('subscription')}>Return to Plans</Button>
                <Button variant="ghost" busy={busy} onClick={cancelPending}>Cancel Order</Button>
              </div>
            </div>
          )}

          {['FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDED'].includes(status) && (
            <div className="demo-billing-note">
              <AlertCircle size={17} />
              <span>
                {status === 'CANCELLED'
                  ? 'Checkout was cancelled. Your account remains unchanged.'
                  : status === 'EXPIRED'
                    ? 'Your Razorpay order window has expired.'
                    : status === 'REFUNDED'
                      ? 'This order was refunded and a credit note was issued.'
                      : order.failureReason || 'Payment could not be completed.'}
              </span>
              <Button variant="secondary" onClick={() => navigate('subscription')}>Try again</Button>
            </div>
          )}

          {status === 'SUCCESS' && (
            <div className="payment-verified-box">
              <div className="invoice-brand-bar">
                <Brand />
                {invoice && <span className="invoice-status-pill">{invoice.status || 'PAID'}</span>}
              </div>
              <p><strong>Payment verified! Your subscription is now active.</strong> Your immutable billing document has been issued.</p>
              {invoice && (
                <div className="payment-invoice-row">
                  <div>
                    <span>Document: <strong>{invoice.invoiceNumber}</strong></span>
                    <span className="muted" style={{ marginLeft: 10 }}>
                      Email: <strong>{invoice.emailDeliveryStatus || 'queued'}</strong>
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <Button variant="secondary" icon={Mail} busy={resending} onClick={resendInvoice}>
                      Resend Email
                    </Button>
                    <a
                      className="btn btn-primary"
                      href={`/api/billing/invoices/${encodeURIComponent(invoice.invoiceNumber)}/pdf`}
                      download={`${invoice.invoiceNumber}.pdf`}
                    >
                      <Download size={16} /> Download Invoice PDF
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

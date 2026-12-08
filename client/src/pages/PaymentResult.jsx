import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, AlertCircle, Download, RefreshCw, ArrowLeft, ShieldAlert, Mail } from 'lucide-react';
import { api } from '../api.js';
import { Button, PageHeading } from '../components.jsx';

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

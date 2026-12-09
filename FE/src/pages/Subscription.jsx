import React, { useEffect, useState } from 'react';
import {
  Crown, Sparkles, Check, ArrowRight, ShieldCheck, CreditCard, Zap,
  ChevronDown, Heart, FlaskConical, RefreshCw, LockKeyhole, Download, Mail, Eye
} from 'lucide-react';
import { api } from '../api.js';
import { Brand, Button, CheckItem, Modal, PageHeading } from '../components.jsx';
import AiUsageIndicator from '../components/AiUsageIndicator.jsx';

const faqs = [
  ['What’s included in the free plan?', 'Your own workspace, 10 code reviews per UTC day, 5 saved snippets, daily check-ins, Array interactive visualizer, Career Goal Mode basics, and your configured Free AI Mentor quota. No credit card needed.'],
  ['How do CodeLens AI Mentor and LensAI work?', 'Both assistants run on the server using Azure AI Foundry when configured. LensAI is grounded in CodeLens documentation for product help, while AI Mentor explains code, Big-O complexity, and data structures without fabricating execution results.'],
  ['How do Razorpay payments and invoices work?', 'Checkout creates a server-priced INR order via the official Razorpay SDK and opens the secure Razorpay Checkout modal (supporting UPI, cards, and netbanking). Subscriptions unlock only after cryptographic HMAC-SHA256 verification and/or signed webhook confirmation, then issue a downloadable PDF invoice.'],
  ['Can I cancel whenever I want?', 'Yes. Paid subscriptions can be cancelled at period end in Plans & billing while preserving your existing snippets and progress through the remainder of your billing period.'],
  ['What happens to my data if I downgrade?', 'Your saved snippets and learning paths remain available. You can still export or delete snippets and complete existing lessons, but adding beyond free plan limits requires Pro or Pro Max.']
];

function formatPriceMajor(minor, currency = 'INR') {
  const num = Number(minor || 0) / 100;
  return Number.isInteger(num) ? String(num) : num.toFixed(2);
}

function loadRazorpayCheckoutScript() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (typeof window.Razorpay === 'function') return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      const checkReady = () => resolve(typeof window.Razorpay === 'function');
      existing.addEventListener('load', checkReady, { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      setTimeout(() => resolve(typeof window.Razorpay === 'function'), 4000);
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(typeof window.Razorpay === 'function');
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

export default function Subscription({ account, setAccount, mutate, notify, setModal, refresh, navigate }) {
  const [interval, setInterval] = useState('monthly');
  const [demoOpen, setDemoOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [busyPlan, setBusyPlan] = useState(null);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [openFaq, setOpenFaq] = useState(0);
  const [catalog, setCatalog] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [resendingInvoice, setResendingInvoice] = useState(null);
  const [previewInvoice, setPreviewInvoice] = useState(null);

  const currentTier = account.subscription?.plan || 'free';
  const isPaid = currentTier === 'pro' || currentTier === 'pro_max';
  const isProMax = currentTier === 'pro_max';
  const razorpayConfigured = Boolean(catalog?.billingModes?.razorpayConfigured || account.billingMode === 'razorpay');
  const razorpayMode = catalog?.billingModes?.razorpayMode || account.razorpayMode || 'test';
  const demo = (account.billingMode === 'demo' || catalog?.billingModes?.demoBilling) && !razorpayConfigured;
  const razorpayActive = razorpayConfigured;
  const catalogLoaded = Boolean(catalog);
  const busy = Boolean(busyPlan) || verifyingPayment;

  useEffect(() => {
    refresh?.().catch(() => {});
    api('/billing/plans').then(setCatalog).catch(() => {});
    setLoadingInvoices(true);
    api('/billing/invoices')
      .then(d => setInvoices(d.invoices || []))
      .catch(() => {})
      .finally(() => setLoadingInvoices(false));
  }, [account.id, currentTier, refresh]);

  const currency = catalog?.currency || 'INR';
  const symbol = catalog?.currencySymbol || (currency === 'INR' ? '₹' : '$');
  const freePlan = catalog?.plans?.find(p => p.planId === 'free');
  const proMonthlyPlan = catalog?.plans?.find(p => p.planId === 'pro_monthly');
  const proMaxMonthlyPlan = catalog?.plans?.find(p => p.planId === 'pro_max_monthly');

  const proMonthlyMinor = proMonthlyPlan?.amountInPaise ?? proMonthlyPlan?.priceMinor ?? 19900;
  const maxMonthlyMinor = proMaxMonthlyPlan?.amountInPaise ?? proMaxMonthlyPlan?.priceMinor ?? 49900;

  const displayedProRate = formatPriceMajor(proMonthlyMinor, currency);
  const displayedMaxRate = formatPriceMajor(maxMonthlyMinor, currency);

  const proBillingDetail = `${symbol}${displayedProRate} billed monthly. Cancel anytime.`;
  const maxBillingDetail = `${symbol}${displayedMaxRate} billed monthly. Cancel anytime.`;

  const startRazorpayCheckout = async (selectedTier = 'pro', confirmDemo = false) => {
    if (busy) return;
    if (!demo && account.isGuest) {
      setModal('auth');
      notify('Create or sign in to an account to link your subscription and invoices.', 'info');
      return;
    }
    if (demo && !confirmDemo) {
      setDemoOpen(true);
      return;
    }

    const planId = selectedTier === 'pro_max' ? 'pro_max_monthly' : 'pro_monthly';

    setBusyPlan(selectedTier);
    try {
      if (demo && confirmDemo) {
        const demoRes = await api('/billing/checkout', {
          method: 'POST',
          body: { interval: 'monthly', confirmDemo: true, provider: 'demo' }
        });
        setAccount(demoRes.account);
        setDemoOpen(false);
        notify('Demo Pro activated. No payment was collected.');
        return;
      }

      const orderData = await api('/payments/create-order', {
        method: 'POST',
        body: { planId, tier: selectedTier, interval: 'monthly' }
      });

      const checkoutAmountInPaise = Number(orderData.amountInPaise ?? orderData.amountMinor ?? orderData.amount);
      if (!Number.isInteger(checkoutAmountInPaise) || checkoutAmountInPaise <= 0) {
        throw new Error('Server returned an invalid Razorpay order amount.');
      }

      sessionStorage.setItem('codelens_last_order_id', orderData.orderId);

      const scriptReady = await loadRazorpayCheckoutScript();
      if (!scriptReady || typeof window.Razorpay !== 'function') {
        notify('Unable to load Razorpay Checkout script. View order status to retry.', 'error');
        history.replaceState({}, '', `/billing?orderId=${encodeURIComponent(orderData.orderId)}#payment-result`);
        navigate?.('payment-result');
        return;
      }

      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: checkoutAmountInPaise,
        currency: orderData.currency || 'INR',
        name: 'CodeLens',
        description: orderData.planName || (selectedTier === 'pro_max' ? 'CodeLens Pro Max (Monthly)' : 'CodeLens Pro (Monthly)'),
        order_id: orderData.razorpayOrderId,
        prefill: {
          name: orderData.prefill?.name || account.profile?.name || '',
          email: orderData.prefill?.email || account.email || ''
        },
        notes: {
          internalOrderId: orderData.orderId,
          planId: orderData.planId
        },
        theme: {
          color: selectedTier === 'pro_max' ? '#5e4db2' : '#358768'
        },
        modal: {
          ondismiss: () => {
            setBusyPlan(null);
            notify('Checkout window closed. No charge completed.', 'info');
          }
        },
        handler: async (response) => {
          setVerifyingPayment(true);
          try {
            const verified = await api('/payments/verify', {
              method: 'POST',
              body: {
                orderId: orderData.orderId,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature
              }
            });
            if (verified.account) setAccount(verified.account);
            await refresh();
            const invRes = await api('/billing/invoices').catch(() => ({ invoices: [] }));
            setInvoices(invRes.invoices || []);
            notify(`Payment verified! ${selectedTier === 'pro_max' ? 'CodeLens Pro Max' : 'CodeLens Pro'} is now active.`);
          } catch (err) {
            notify(err.message || 'Payment signature verification failed.', 'error');
            history.replaceState({}, '', `/billing?orderId=${encodeURIComponent(orderData.orderId)}#payment-result`);
            navigate?.('payment-result');
          } finally {
            setVerifyingPayment(false);
            setBusyPlan(null);
          }
        }
      });

      rzp.on('payment.failed', (failure) => {
        const msg = failure?.error?.description || 'Payment failed in Razorpay Checkout. Please try again.';
        setBusyPlan(null);
        notify(msg, 'error');
      });

      rzp.open();
    } catch (e) {
      setBusyPlan(null);
      notify(e.message, 'error');
    }
  };

  const manage = async () => {
    setCancelOpen(true);
  };

  const handleCancelSubscription = async () => {
    setBusyPlan('cancel');
    try {
      if (account.subscription.demo) {
        await mutate('/billing/cancel-demo', {}, 'POST', 'Demo Pro cancelled. Your data is still here.');
      } else {
        const res = await api('/billing/cancel', { method: 'POST', body: { immediate: false } });
        if (res.account) setAccount(res.account);
        notify('Subscription cancellation scheduled for the end of the billing period.');
      }
      setCancelOpen(false);
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusyPlan(null);
    }
  };

  const handleResendInvoice = async (invoiceNumber) => {
    if (!invoiceNumber || resendingInvoice) return;
    setResendingInvoice(invoiceNumber);
    try {
      const res = await api(`/billing/invoices/${encodeURIComponent(invoiceNumber)}/resend`, {
        method: 'POST'
      });
      setInvoices(prev => prev.map(inv => (
        inv.invoiceNumber === invoiceNumber
          ? {
              ...inv,
              emailDeliveryStatus: res.deliveryStatus || (res.sent ? 'sent' : 'retrying'),
              emailSentAt: res.emailSentAt || inv.emailSentAt,
              lastEmailError: res.error || null
            }
          : inv
      )));
      if (previewInvoice?.invoiceNumber === invoiceNumber) {
        setPreviewInvoice(prev => prev ? {
          ...prev,
          emailDeliveryStatus: res.deliveryStatus || (res.sent ? 'sent' : 'retrying'),
          emailSentAt: res.emailSentAt || prev.emailSentAt
        } : null);
      }
      if (res.sent) {
        notify(`Invoice ${invoiceNumber} sent to ${res.recipient}.`);
      } else {
        notify(res.error || 'Email delivery queued for retry.', 'info');
      }
    } catch (e) {
      notify(e.message || 'Could not resend invoice email.', 'error');
    } finally {
      setResendingInvoice(null);
    }
  };

  const freeMentorLimit = freePlan?.aiQuota?.mentor?.limit ?? 2;
  const freeMentorPeriod = freePlan?.aiQuota?.mentor?.period ?? 'monthly';
  const proMentorLimit = proMonthlyPlan?.aiQuota?.mentor?.limit ?? 200;
  const proMentorPeriod = proMonthlyPlan?.aiQuota?.mentor?.period ?? 'monthly';
  const maxMentorLimit = proMaxMonthlyPlan?.aiQuota?.mentor?.limit ?? 1000;
  const maxMentorPeriod = proMaxMonthlyPlan?.aiQuota?.mentor?.period ?? 'monthly';

  return (
    <>
      <PageHeading
        eyebrow="A LITTLE MORE POSSIBILITY"
        title="Invest in your"
        accent="next chapter."
        description="Start for free. Upgrade with Razorpay whenever you’re ready for advanced execution, AI intelligence, and priority analysis."
      >
        <div className="billing-heading-art">
          <Crown size={37} />
          <Sparkles size={18} />
          <span>For the things you’ll build.</span>
        </div>
      </PageHeading>

      <div className={`billing-status ${isPaid ? 'is-pro' : ''}`}>
        <span className={`icon-tile ${isPaid ? 'mint' : 'lilac'}`}>
          {isPaid ? <Crown size={23} /> : <Heart size={23} />}
        </span>
        <div>
          <h3>
            You’re on {isProMax ? 'CodeLens Pro Max' : currentTier === 'pro' ? 'CodeLens Pro' : 'the Free plan'}
            {account.subscription.demo && <span className="demo-tag">DEMO</span>}
            {razorpayActive && razorpayMode === 'test' && <span className="demo-tag">RAZORPAY TEST</span>}
          </h3>
          <p>
            {isPaid
              ? account.subscription.cancelAtPeriodEnd
                ? 'Cancellation scheduled. You keep full paid access until your current billing period ends.'
                : `${account.subscription.interval === 'yearly' ? 'Yearly' : 'Monthly'} plan · ${account.subscription.demo ? 'local demo, no charges' : 'Razorpay subscription active'}`
              : 'Everything you need to start showing up. No expiry, no pressure.'}
          </p>
        </div>
        {isPaid && (
          <Button variant="secondary" icon={CreditCard} busy={busy} onClick={manage}>
            Manage {account.subscription.demo ? 'demo plan' : 'billing'}
          </Button>
        )}
        <button
          className="icon-btn"
          aria-label="Refresh subscription status"
          onClick={async () => {
            try {
              await refresh();
              notify('Subscription status refreshed.');
            } catch (e) {
              notify(e.message, 'error');
            }
          }}
        >
          <RefreshCw size={17} />
        </button>
      </div>

      {verifyingPayment && (
        <div className="demo-billing-note" role="status">
          <RefreshCw size={17} />
          <span><strong>Verifying Razorpay payment…</strong> Confirming cryptographic signature with CodeLens server.</span>
        </div>
      )}

      {account.entitlements?.aiQuota?.mentor && (
        <div style={{ marginBottom: 20, display: 'grid', gap: 10 }}>
          <AiUsageIndicator
            quota={account.entitlements.aiQuota.mentor}
            plan={currentTier}
            label="AI Mentor & LensAI"
          />
          {account.entitlements?.usage?.codeReviewsToday && (
            <div className="demo-billing-note" style={{ marginTop: 0, justifyContent: 'space-between', padding: '10px 14px' }}>
              <span><strong>Your Code Reviews Today:</strong> Used {account.entitlements.usage.codeReviewsToday.used} / {account.entitlements.usage.codeReviewsToday.limit}</span>
              <span>Remaining: <strong>{account.entitlements.usage.codeReviewsToday.remaining}</strong> · Snippets: {account.entitlements.usage.savedSnippets?.used ?? 0} / {account.entitlements.usage.savedSnippets?.limit ?? 5}</span>
            </div>
          )}
        </div>
      )}

      {demo && (
        <div className="demo-billing-note">
          <FlaskConical size={17} />
          <span><strong>Local demo billing.</strong> Explore Pro without a card. No real payment or recurring charge.</span>
        </div>
      )}
      {razorpayActive && razorpayMode === 'test' && (
        <div className="demo-billing-note">
          <FlaskConical size={17} />
          <span><strong>Razorpay Test Mode.</strong> Checkout uses official Razorpay Test orders and verifies HMAC-SHA256 signatures without live funds.</span>
        </div>
      )}
      {catalogLoaded && !razorpayActive && !demo && (
        <div className="demo-billing-note">
          <LockKeyhole size={17} />
          <span>Razorpay keys are not loaded on the backend yet. Ensure <code>RAZORPAY_KEY_ID</code> and <code>RAZORPAY_KEY_SECRET</code> are set in <code>.env</code> and restart the backend server.</span>
        </div>
      )}

      <div className="billing-toggle-wrap">
        <span className="billing-currency">
          Introductory monthly plans in {currency} ({symbol}){demo ? ' · illustrative in demo mode' : ' · secure INR Razorpay checkout'}
        </span>
      </div>

      <div className="pricing-grid">
        <section className="card pricing-card free-plan">
          <span className="icon-tile lilac"><CodeIcon /></span>
          <div className="plan-eyebrow">THE FIRST STEP</div>
          <h2>Free</h2>
          <p>A focused place to find your rhythm.</p>
          <div className="plan-price"><strong>{symbol}0</strong><span>/ month</span></div>
          <Button variant="secondary" disabled={!isPaid} onClick={manage}>
            {isPaid ? 'Manage your current plan' : <><Check size={17} />Your current plan</>}
          </Button>
          <div className="plan-divider" />
          <span className="section-label">A GOOD PLACE TO START</span>
          <ul className="feature-list">
            <CheckItem>{freePlan?.entitlements?.analysesPerDay ?? 10} code reviews per day</CheckItem>
            <CheckItem>{freePlan?.entitlements?.maxSnippets ?? 5} saved snippets</CheckItem>
            <CheckItem>{freeMentorLimit} shared AI interactions ({freeMentorPeriod}, LensAI + AI Mentor)</CheckItem>
            <CheckItem>Array interactive data-structure visualizer</CheckItem>
            <CheckItem>Basic code execution &amp; Career Goal Mode</CheckItem>
            <CheckItem>4 learning paths &amp; LensAI Help Assistant</CheckItem>
          </ul>
          <span className="plan-footnote">No card. No countdown. Just you, building.</span>
        </section>

        <section className="card pricing-card pro-plan">
          <div className="pro-ribbon"><Sparkles size={14} />MOST POPULAR FOR BUILDERS</div>
          <div className="pro-card-top">
            <span className="icon-tile mint-solid"><Crown size={26} /></span>
            <span className="recommended-badge">FOR YOUR BUILDER ERA</span>
          </div>
          <div className="plan-eyebrow">YOUR NEXT CHAPTER</div>
          <h2>Pro<span>✦</span></h2>
          <p>More space for the things you’ll figure out.</p>
          <div className="plan-price"><strong>{symbol}{displayedProRate}</strong><span>/ month</span></div>
          <p className="billing-detail">{proBillingDetail}</p>
          <Button
            icon={currentTier === 'pro' || isProMax ? Check : ArrowRight}
            busy={busyPlan === 'pro'}
            disabled={isPaid || busy}
            onClick={() => startRazorpayCheckout('pro', false)}
          >
            {isProMax
              ? 'Included in Pro Max'
              : currentTier === 'pro'
                ? 'Your current plan'
                : demo
                  ? 'Explore Pro · demo'
                  : 'Upgrade to Pro with Razorpay'}
          </Button>
          <div className="plan-divider" />
          <span className="section-label">EVERYTHING IN FREE, PLUS</span>
          <ul className="feature-list">
            <CheckItem>{proMonthlyPlan?.entitlements?.analysesPerDay ?? 100} code reviews per day</CheckItem>
            <CheckItem>Up to {proMonthlyPlan?.entitlements?.maxSnippets ?? 500} saved snippets</CheckItem>
            <CheckItem>{proMentorLimit} shared AI interactions ({proMentorPeriod}, LensAI + AI Mentor)</CheckItem>
            <CheckItem>Stack, Queue, Linked List, Heap, Tree &amp; Graph visualizers</CheckItem>
            <CheckItem>Call Stack &amp; Memory Allocation Visualizers + AI Code Optimization</CheckItem>
            <CheckItem>Up to {proMonthlyPlan?.entitlements?.maxCustomTopics ?? 30} custom learning paths</CheckItem>
          </ul>
          <span className="plan-footnote">
            <ShieldCheck size={15} />
            {demo ? 'Demo only. No payment collected.' : `Checkout via Razorpay (${razorpayMode || 'test'} mode · UPI / Cards / NetBanking).`}
          </span>
          <div className="pricing-orbit" />
        </section>

        <section className="card pricing-card pro-plan pro-max-plan">
          <div className="pro-ribbon"><Sparkles size={14} />MAXIMUM WORKSPACE INTELLIGENCE</div>
          <div className="pro-card-top">
            <span className="icon-tile mint-solid"><Zap size={24} /></span>
            <span className="recommended-badge">PRIORITY AI ENGINE</span>
          </div>
          <div className="plan-eyebrow">DEEP ARCHITECT TIER</div>
          <h2>Pro Max<span>⚡</span></h2>
          <p>Multi-strategy AI optimization, deep telemetry &amp; expanded scale.</p>
          <div className="plan-price"><strong>{symbol}{displayedMaxRate}</strong><span>/ month</span></div>
          <p className="billing-detail">{maxBillingDetail}</p>
          <Button
            icon={isProMax ? Check : ArrowRight}
            busy={busyPlan === 'pro_max'}
            disabled={isProMax || (demo && !razorpayActive) || busy}
            onClick={() => startRazorpayCheckout('pro_max', false)}
          >
            {isProMax
              ? 'Your current plan'
              : currentTier === 'pro'
                ? 'Upgrade to Pro Max'
                : 'Get Pro Max with Razorpay'}
          </Button>
          <div className="plan-divider" />
          <span className="section-label">EVERYTHING IN PRO, PLUS</span>
          <ul className="feature-list">
            <CheckItem>{maxMentorLimit} shared AI interactions ({maxMentorPeriod})</CheckItem>
            <CheckItem>Multi-strategy AI Optimization (up to 3 strategies)</CheckItem>
            <CheckItem>Priority AI processing &amp; deep execution telemetry</CheckItem>
            <CheckItem>{proMaxMonthlyPlan?.entitlements?.maxTraceSteps ?? 5000} runtime execution trace steps</CheckItem>
            <CheckItem>{proMaxMonthlyPlan?.entitlements?.analysesPerDay ?? 500} code reviews per day</CheckItem>
            <CheckItem>Up to {proMaxMonthlyPlan?.entitlements?.maxSnippets ?? 2000} saved snippets</CheckItem>
          </ul>
          <span className="plan-footnote">
            <ShieldCheck size={15} />
            {demo && !razorpayActive ? 'Pro Max requires Razorpay checkout.' : `Instant upgrade via Razorpay (${razorpayMode || 'test'} mode).`}
          </span>
        </section>
      </div>

      <div className="pricing-reassurance">
        <span><ShieldCheck size={19} />Your data stays yours</span>
        <span><Heart size={19} />Built for steady progress</span>
        <span><CreditCard size={19} />{demo ? 'No charges in demo mode' : 'Verified via Razorpay HMAC-SHA256 & webhooks'}</span>
      </div>

      {/* Billing History & Invoices */}
      <section className="card billing-history-card" aria-label="Billing History and Invoices">
        <div className="card-heading">
          <div>
            <span className="eyebrow">BILLING HISTORY</span>
            <h2>Invoices &amp; receipts.</h2>
          </div>
          <div className="billing-history-brand">
            <Brand />
          </div>
        </div>
        {loadingInvoices ? (
          <p className="muted">Loading billing history…</p>
        ) : invoices.length === 0 ? (
          <p className="muted">No paid invoices yet. Confirmed Razorpay payments automatically generate downloadable A4 PDF invoices here.</p>
        ) : (
          <div className="invoice-table-wrap">
            <table className="invoice-table">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Date</th>
                  <th>Plan</th>
                  <th>Tax</th>
                  <th>Total</th>
                  <th>Status</th>
                  <th>Email</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map(inv => {
                  const taxMinor = Number(inv.taxBreakdown?.totalTaxMinor || 0);
                  const emailStatus = String(inv.emailDeliveryStatus || 'queued').toLowerCase();
                  return (
                    <tr key={inv.invoiceNumber}>
                      <td><strong>{inv.invoiceNumber}</strong></td>
                      <td>{inv.issuedAt ? new Date(inv.issuedAt).toISOString().slice(0, 10) : '-'}</td>
                      <td>{inv.planSnapshot?.name || 'CodeLens Pro'}</td>
                      <td>{inv.taxBreakdown?.taxApplied ? `${symbol}${formatPriceMajor(taxMinor, inv.currency)}` : 'GST N/A'}</td>
                      <td><strong>{formatPriceMajor(inv.totalMinor, inv.currency)} {inv.currency}</strong></td>
                      <td><span className={`invoice-status-pill status-${String(inv.status || '').toLowerCase()}`}>{inv.status}</span></td>
                      <td>
                        <span className={`email-status-pill status-${emailStatus}`} title={inv.lastEmailError || ''}>
                          {emailStatus}
                        </span>
                      </td>
                      <td className="invoice-actions-cell">
                        <button
                          type="button"
                          className="text-link invoice-action-btn"
                          onClick={() => setPreviewInvoice(inv)}
                          title="Preview invoice details"
                        >
                          <Eye size={14} /> Preview
                        </button>
                        <a
                          className="text-link"
                          href={`/api/billing/invoices/${encodeURIComponent(inv.invoiceNumber)}/pdf`}
                          download={`${inv.invoiceNumber}.pdf`}
                        >
                          <Download size={14} /> PDF
                        </a>
                        <button
                          type="button"
                          className="text-link invoice-action-btn"
                          disabled={resendingInvoice === inv.invoiceNumber}
                          onClick={() => handleResendInvoice(inv.invoiceNumber)}
                          title="Resend invoice PDF to your email"
                        >
                          <Mail size={14} /> {resendingInvoice === inv.invoiceNumber ? 'Sending…' : 'Resend'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="faq-section">
        <div>
          <span className="eyebrow">NO SMALL PRINT ENERGY</span>
          <h2>A few good questions.</h2>
          <p className="muted">A little clarity before your next step.</p>
        </div>
        <div className="faq-list">
          {faqs.map(([question, answer], i) => (
            <div className={`faq-item ${openFaq === i ? 'open' : ''}`} key={question}>
              <button aria-expanded={openFaq === i} aria-controls={`faq-${i}`} onClick={() => setOpenFaq(openFaq === i ? null : i)}>
                {question}
                <ChevronDown size={18} />
              </button>
              {openFaq === i && <p id={`faq-${i}`}>{answer}</p>}
            </div>
          ))}
        </div>
      </section>

      {demoOpen && (
        <Modal title="Try your next chapter. On us." subtitle="This is a demo subscription, not a purchase." onClose={() => setDemoOpen(false)}>
          <div className="demo-confirm">
            <span className="icon-tile mint"><FlaskConical size={29} /></span>
            <div>
              <h3>CodeLens Pro · {interval}</h3>
              <p>Pro features will be unlocked in your local workspace. No card, no recurring charge.</p>
            </div>
          </div>
          <p className="fine-print">To test real Razorpay checkout, configure RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET in .env.</p>
          <div className="modal-actions">
            <Button variant="ghost" onClick={() => setDemoOpen(false)}>Not now</Button>
            <Button busy={busy} icon={Sparkles} onClick={() => startRazorpayCheckout('pro', true)}>Activate demo Pro</Button>
          </div>
        </Modal>
      )}

      {cancelOpen && (
        <Modal
          title="Back to a little less."
          subtitle={account.subscription.demo ? 'Cancel your demo Pro plan and return to Free.' : 'Schedule cancellation of your paid subscription.'}
          onClose={() => setCancelOpen(false)}
        >
          <p className="muted">Your existing data stays saved. Free plan limits apply once your billing period returns to Free.</p>
          <div className="modal-actions">
            <Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep {isProMax ? 'Pro Max' : account.subscription.demo ? 'demo Pro' : 'Pro'}</Button>
            <Button variant="danger" busy={busy} onClick={handleCancelSubscription}>
              {account.subscription.demo ? 'Return to Free' : 'Cancel subscription'}
            </Button>
          </div>
        </Modal>
      )}

      {previewInvoice && (
        <Modal
          title={`${previewInvoice.type === 'invoice' ? 'Tax Invoice' : previewInvoice.type === 'credit_note' ? 'Credit Note' : 'Payment Receipt'} · ${previewInvoice.invoiceNumber}`}
          subtitle={previewInvoice.planSnapshot?.name || 'CodeLens Subscription'}
          onClose={() => setPreviewInvoice(null)}
        >
          <div className="invoice-preview-modal">
            <div className="invoice-brand-bar">
              <Brand />
              <div className="invoice-brand-meta">
                <span className={`invoice-status-pill status-${String(previewInvoice.status || '').toLowerCase()}`}>{previewInvoice.status}</span>
                <code>{previewInvoice.invoiceNumber}</code>
              </div>
            </div>
            <div className="invoice-preview-grid">
              <div>
                <span className="section-label">BILLED TO</span>
                <p><strong>{previewInvoice.buyerSnapshot?.name || 'CodeLens Subscriber'}</strong></p>
                <p className="muted">{previewInvoice.buyerSnapshot?.email || '-'}</p>
                {previewInvoice.buyerSnapshot?.state && <p className="muted">{previewInvoice.buyerSnapshot.state}</p>}
              </div>
              <div>
                <span className="section-label">RAZORPAY &amp; STATUS</span>
                <p>Status: <strong>{previewInvoice.status}</strong></p>
                <p className="muted">Payment Ref: <code>{previewInvoice.razorpayPaymentId || previewInvoice.paymentReference || previewInvoice.orderId}</code></p>
                <p className="muted">Email Status: <strong>{previewInvoice.emailDeliveryStatus || 'queued'}</strong></p>
              </div>
            </div>
            <div className="invoice-preview-totals">
              <div><span>Subtotal</span><strong>{formatPriceMajor(previewInvoice.subtotalMinor, previewInvoice.currency)} {previewInvoice.currency}</strong></div>
              {(previewInvoice.discountMinor || 0) > 0 && (
                <div><span>Discount</span><strong>-{formatPriceMajor(previewInvoice.discountMinor, previewInvoice.currency)} {previewInvoice.currency}</strong></div>
              )}
              <div>
                <span>{previewInvoice.taxBreakdown?.taxApplied ? `Tax (${previewInvoice.taxBreakdown.regime} ${previewInvoice.taxBreakdown.ratePercent}%)` : 'Tax (GST N/A)'}</span>
                <strong>{formatPriceMajor(previewInvoice.taxBreakdown?.totalTaxMinor || 0, previewInvoice.currency)} {previewInvoice.currency}</strong>
              </div>
              <div className="invoice-preview-grand">
                <span>Grand Total</span>
                <strong>{formatPriceMajor(previewInvoice.totalMinor, previewInvoice.currency)} {previewInvoice.currency}</strong>
              </div>
            </div>
            <p className="fine-print">Thank you for choosing CodeLens! Need help? Reach our support team at {previewInvoice.sellerSnapshot?.supportEmail || 'codelens044@gmail.com'}.</p>
          </div>
          <div className="modal-actions">
            <Button
              variant="secondary"
              icon={Mail}
              busy={resendingInvoice === previewInvoice.invoiceNumber}
              onClick={() => handleResendInvoice(previewInvoice.invoiceNumber)}
            >
              Resend Email
            </Button>
            <a
              className="btn btn-primary"
              href={`/api/billing/invoices/${encodeURIComponent(previewInvoice.invoiceNumber)}/pdf`}
              download={`${previewInvoice.invoiceNumber}.pdf`}
            >
              <Download size={16} /> Download PDF
            </a>
          </div>
        </Modal>
      )}
    </>
  );
}

function CodeIcon() { return <Zap size={25} />; }

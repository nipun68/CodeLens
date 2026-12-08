import React, { useEffect, useState } from 'react';
import {
  Crown, Sparkles, Check, ArrowRight, ShieldCheck, CreditCard, Zap,
  ChevronDown, Heart, FlaskConical, RefreshCw, LockKeyhole, Download, FileText, Mail, Eye
} from 'lucide-react';
import { api } from '../api.js';
import { Button, CheckItem, Modal, PageHeading } from '../components.jsx';
import AiUsageIndicator from '../components/AiUsageIndicator.jsx';

const faqs = [
  ['What’s included in the free plan?', 'Your own workspace, 10 code reviews per UTC day, 5 saved snippets, daily check-ins, Array interactive visualizer, Career Goal Mode basics, and your configured Free AI Mentor quota. No credit card needed.'],
  ['How do CodeLens AI Mentor and XYZ work?', 'Both assistants run on the server using Azure AI Foundry when configured. XYZ is grounded in CodeLens documentation for product help, while AI Mentor explains code, Big-O complexity, and data structures without fabricating execution results.'],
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
  const manage = async () => { if (account.subscription.demo) { setCancelOpen(true); return; } setBusy(true); try { const data = await api('/billing/portal', { method: 'POST' }); location.assign(data.url); } catch (e) { notify(e.message, 'error'); } finally { setBusy(false); } };
  return <><PageHeading eyebrow="A LITTLE MORE POSSIBILITY" title="Invest in your" accent="next chapter." description="Start for free. Make more room for your momentum when you’re ready."><div className="billing-heading-art"><Crown size={37} /><Sparkles size={18} /><span>For the things you’ll build.</span></div></PageHeading>
    <div className={`billing-status ${pro ? 'is-pro' : ''}`}><span className={`icon-tile ${pro ? 'mint' : 'lilac'}`}>{pro ? <Crown size={23} /> : <Heart size={23} />}</span><div><h3>You’re on {pro ? 'CodeLens Pro' : 'the Free plan'}{account.subscription.demo && <span className="demo-tag">DEMO</span>}</h3><p>{pro ? account.subscription.cancelAtPeriodEnd ? 'Cancellation scheduled. You keep Pro until your billing period ends.' : `${account.subscription.interval === 'yearly' ? 'Yearly' : 'Monthly'} plan · ${account.subscription.demo ? 'local demo, no charges' : 'subscription active'}` : 'Everything you need to start showing up. No expiry, no pressure.'}</p></div>{pro && <Button variant="secondary" icon={CreditCard} busy={busy} onClick={manage}>Manage {account.subscription.demo ? 'demo plan' : 'billing'}</Button>}<button className="icon-btn" aria-label="Refresh subscription status" onClick={async () => { try { await refresh(); notify('Subscription status refreshed.'); } catch (e) { notify(e.message, 'error'); } }}><RefreshCw size={17} /></button></div>
    {demo && <div className="demo-billing-note"><FlaskConical size={17} /><span><strong>Local demo billing.</strong> Explore Pro without a card. No real payment or recurring charge.</span></div>}{account.billingMode === 'unavailable' && <div className="demo-billing-note"><LockKeyhole size={17} /><span>Payments are not configured. Add Stripe keys and price IDs to enable checkout.</span></div>}
    <div className="billing-toggle-wrap"><div className="segmented billing-toggle"><button className={interval === 'monthly' ? 'selected' : ''} onClick={() => setInterval('monthly')}>Monthly</button><button className={interval === 'yearly' ? 'selected' : ''} onClick={() => setInterval('yearly')}>Yearly<span>Save 33%</span></button></div><span className="billing-currency">Prices in USD{demo ? ' · illustrative in demo mode' : ''}</span></div>
    <div className="pricing-grid"><section className="card pricing-card free-plan"><span className="icon-tile lilac"><CodeIcon /></span><div className="plan-eyebrow">THE FIRST STEP</div><h2>Free</h2><p>A focused place to find your rhythm.</p><div className="plan-price"><strong>$0</strong><span>/ forever</span></div><Button variant="secondary" disabled={!pro} onClick={manage}>{pro ? 'Manage your current plan' : <><Check size={17} />Your current plan</>}</Button><div className="plan-divider" /><span className="section-label">A GOOD PLACE TO START</span><ul className="feature-list"><CheckItem>10 code reviews per day</CheckItem><CheckItem>5 saved snippets</CheckItem><CheckItem>JavaScript, HTML & CSS checks</CheckItem><CheckItem>Daily check-ins & learning streaks</CheckItem><CheckItem>Four built-in learning paths</CheckItem><CheckItem>Profile, progress & snippet exports</CheckItem></ul><span className="plan-footnote">No card. No countdown. Just you, building.</span></section>
    <section className="card pricing-card pro-plan"><div className="pro-ribbon"><Sparkles size={14} />A LITTLE ROOM TO GROW</div><div className="pro-card-top"><span className="icon-tile mint-solid"><Crown size={26} /></span><span className="recommended-badge">FOR YOUR BUILDER ERA</span></div><div className="plan-eyebrow">YOUR NEXT CHAPTER</div><h2>Pro<span>✦</span></h2><p>More space for the things you’ll figure out.</p><div className="plan-price"><strong>${interval === 'monthly' ? '12' : '8'}</strong><span>/ month</span></div><p className="billing-detail">{interval === 'monthly' ? '$12 billed monthly. Cancel anytime.' : '$96 billed yearly. Save $48 each year.'}</p><Button icon={pro ? Check : ArrowRight} busy={busy} disabled={pro || account.billingMode === 'unavailable'} onClick={() => checkout(false)}>{pro ? 'Your current plan' : demo ? 'Explore Pro · demo' : 'Make room for Pro'}</Button><div className="plan-divider" /><span className="section-label">EVERYTHING IN FREE, PLUS</span><ul className="feature-list"><CheckItem>100 code reviews per day</CheckItem><CheckItem>Up to 500 saved snippets</CheckItem><CheckItem>Create your own learning topics</CheckItem><CheckItem>Up to 30 personal learning paths</CheckItem><CheckItem>Keep every breakthrough organized</CheckItem><CheckItem>Monthly or yearly billing options</CheckItem></ul><span className="plan-footnote"><ShieldCheck size={15} />{demo ? 'Demo only. No payment collected.' : 'Secure checkout, powered by Stripe.'}</span><div className="pricing-orbit" /></section></div>
    <div className="pricing-reassurance"><span><ShieldCheck size={19} />Your data stays yours</span><span><Heart size={19} />Built for steady progress</span><span><CreditCard size={19} />{demo ? 'No charges in demo mode' : 'Cancel from the billing portal'}</span></div>
    <section className="faq-section"><div><span className="eyebrow">NO SMALL PRINT ENERGY</span><h2>A few good questions.</h2><p className="muted">A little clarity before your next step.</p></div><div className="faq-list">{faqs.map(([question, answer], i) => <div className={`faq-item ${openFaq === i ? 'open' : ''}`} key={question}><button aria-expanded={openFaq === i} aria-controls={`faq-${i}`} onClick={() => setOpenFaq(openFaq === i ? null : i)}>{question}<ChevronDown size={18} /></button>{openFaq === i && <p id={`faq-${i}`}>{answer}</p>}</div>)}</div></section>
    {demoOpen && <Modal title="Try your next chapter. On us." subtitle="This is a demo subscription, not a purchase." onClose={() => setDemoOpen(false)}><div className="demo-confirm"><span className="icon-tile mint"><FlaskConical size={29} /></span><div><h3>CodeLens Pro · {interval}</h3><p>Pro features will be unlocked in your local workspace. No card, no Stripe subscription, no recurring charge.</p></div></div><p className="fine-print">To test real payments, configure Stripe test keys, product price IDs, and a signed webhook in .env.</p><div className="modal-actions"><Button variant="ghost" onClick={() => setDemoOpen(false)}>Not now</Button><Button busy={busy} icon={Sparkles} onClick={() => checkout(true)}>Activate demo Pro</Button></div></Modal>}
    {cancelOpen && <Modal title="Back to a little less." subtitle="Cancel your demo Pro plan and return to Free." onClose={() => setCancelOpen(false)}><p className="muted">Your existing data stays saved. Free plan limits apply to new reviews, snippets, and topics immediately.</p><div className="modal-actions"><Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep demo Pro</Button><Button variant="danger" busy={busy} onClick={async () => { setBusy(true); try { await mutate('/billing/cancel-demo', {}, 'POST', 'Demo Pro cancelled. Your data is still here.'); setCancelOpen(false); } catch (e) { notify(e.message, 'error'); } finally { setBusy(false); } }}>Return to Free</Button></div></Modal>}
  </>;
}
function CodeIcon() { return <Zap size={25} />; }

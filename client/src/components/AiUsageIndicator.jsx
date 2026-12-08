import React from 'react';
import { Sparkles, Crown, Clock, ArrowUpRight } from 'lucide-react';

export default function AiUsageIndicator({ quota, plan = 'free', onUpgrade, label = 'AI Mentor', compact = false }) {
  if (!quota) return null;

  const limit = quota.limit ?? 0;
  const remaining = quota.remaining ?? 0;
  const used = quota.used ?? 0;
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  const normalizedPlan = plan === 'pro_max' ? 'pro_max' : plan === 'pro' ? 'pro' : 'free';
  const resetLabel = quota.period === 'lifetime'
    ? 'Lifetime allowance'
    : quota.resetAt
      ? `Resets ${new Date(quota.resetAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} (${quota.period})`
      : `Per ${quota.period}`;

  return (
    <div className={`ai-usage-indicator ${quota.exhausted ? 'is-exhausted' : ''} ${compact ? 'is-compact' : ''}`}>
      <div className="ai-usage-top">
        <div className="ai-usage-title">
          <Sparkles size={15} />
          <span>{label} quota</span>
          <span className={`ai-plan-pill ${normalizedPlan !== 'free' ? 'is-pro' : ''}`}>
            {normalizedPlan === 'pro_max'
              ? <><Crown size={11} /> PRO MAX</>
              : normalizedPlan === 'pro'
                ? <><Crown size={11} /> PRO</>
                : 'FREE'}
          </span>
        </div>
        <div className="ai-usage-counts">
          Used: <strong>{used}</strong> / {limit} · Remaining: <strong>{remaining}</strong>
        </div>
      </div>

      <div className="ai-usage-bar" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={Math.max(1, limit)}>
        <div className="ai-usage-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="ai-usage-meta">
        <span><Clock size={12} /> {resetLabel}{quota.shared ? ' · Shared: XYZ & Mentor' : ''}</span>
        {(quota.exhausted || (normalizedPlan === 'free' && remaining <= 1)) && onUpgrade && (
          <button type="button" className="ai-upgrade-link" onClick={onUpgrade}>
            {quota.exhausted ? 'Upgrade to Pro' : 'Get more'} <ArrowUpRight size={13} />
          </button>
        )}
      </div>
    </div>
  );
}

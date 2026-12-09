import { getAccount, saasStore } from '../models/index.js';
import { getBillingConfig } from '../config/billingConfig.js';
import { sendSubscriptionReminderEmail } from '../email.js';

const TEMPLATE_TYPE = 'subscription_expiry_reminder';
const MS_PER_DAY = 86400000;

function formatPlanTitle(sub) {
  if (sub.tier === 'pro_max') {
    return sub.interval === 'yearly' ? 'CodeLens Pro Max (Yearly)' : 'CodeLens Pro Max';
  }
  return sub.interval === 'yearly' ? 'CodeLens Pro (Yearly)' : 'CodeLens Pro';
}

function buildReminderDedupeKey(accountId, currentPeriodEnd) {
  const periodDay = new Date(currentPeriodEnd).toISOString().slice(0, 10);
  return `${accountId}:${periodDay}`;
}

/**
 * Checks active paid subscriptions ending within `reminderDays` (default 5 days, covering the 3-5 day reminder window)
 * and sends one reminder email per billing period via Gmail/SMTP (or dev-simulated queue).
 */
export async function processSubscriptionExpiryReminders({
  now = new Date(),
  reminderDays = 5,
  env = process.env
} = {}) {
  const windowStart = now instanceof Date ? now : new Date(now);
  const windowEnd = new Date(windowStart.getTime() + Math.max(1, Number(reminderDays) || 5) * MS_PER_DAY);
  const expiring = await saasStore.listExpiringUserSubscriptions({ windowStart, windowEnd });
  const billingCfg = getBillingConfig(env);

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const results = [];

  for (const sub of expiring) {
    const account = await getAccount(sub.accountId);
    if (!account?.email) {
      skipped++;
      results.push({ accountId: sub.accountId, status: 'skipped', reason: 'missing_email' });
      continue;
    }

    const dedupeKey = buildReminderDedupeKey(sub.accountId, sub.currentPeriodEnd);
    const recentLogs = await saasStore.listEmailDeliveryLogs({ accountId: sub.accountId, limit: 30 });
    const alreadySent = recentLogs.find(
      l => l.templateType === TEMPLATE_TYPE && l.relatedEntityId === dedupeKey && l.status === 'sent'
    );
    if (alreadySent) {
      skipped++;
      results.push({ accountId: sub.accountId, status: 'skipped', reason: 'already_sent' });
      continue;
    }

    const endMs = new Date(sub.currentPeriodEnd).getTime();
    const daysRemaining = Math.max(1, Math.ceil((endMs - windowStart.getTime()) / MS_PER_DAY));
    const planName = formatPlanTitle(sub);

    const log = await saasStore.createEmailDeliveryLog({
      accountId: sub.accountId,
      recipient: account.email,
      templateType: TEMPLATE_TYPE,
      relatedEntityId: dedupeKey,
      status: 'queued',
      attempts: 0,
      maxAttempts: 3,
      payloadMeta: {
        tier: sub.tier,
        planId: sub.planId,
        daysRemaining,
        currentPeriodEnd: new Date(sub.currentPeriodEnd).toISOString()
      }
    });

    try {
      const emailRes = await sendSubscriptionReminderEmail({
        to: account.email,
        name: account.state?.profile?.name || 'Learner',
        planName,
        daysRemaining,
        currentPeriodEnd: sub.currentPeriodEnd,
        cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
        appUrl: billingCfg.appUrl
      });

      if (emailRes.success) {
        await saasStore.updateEmailDeliveryLog(log.logId, {
          status: 'sent',
          attempts: 1,
          messageId: emailRes.messageId || null,
          mode: emailRes.mode || null,
          lastError: null
        });
        sent++;
        results.push({ accountId: sub.accountId, status: 'sent', daysRemaining, mode: emailRes.mode || null });
      } else {
        await saasStore.updateEmailDeliveryLog(log.logId, {
          status: 'failed',
          attempts: 1,
          mode: emailRes.mode || null,
          lastError: emailRes.error || 'Email delivery failed'
        });
        failed++;
        results.push({ accountId: sub.accountId, status: 'failed', error: emailRes.error || 'Email delivery failed' });
      }
    } catch (err) {
      await saasStore.updateEmailDeliveryLog(log.logId, {
        status: 'failed',
        attempts: 1,
        lastError: err.message
      });
      failed++;
      results.push({ accountId: sub.accountId, status: 'failed', error: err.message });
    }
  }

  return {
    checked: expiring.length,
    sent,
    skipped,
    failed,
    results
  };
}

/**
 * Starts the periodic background check for expiring subscriptions.
 */
export function startSubscriptionReminderScheduler({
  intervalMs = 6 * 60 * 60 * 1000,
  initialDelayMs = 10000,
  reminderDays = 5
} = {}) {
  const runSweep = () => {
    processSubscriptionExpiryReminders({ reminderDays }).catch(err => {
      console.error('[Subscription Reminder Sweep Error]:', err.message);
    });
  };

  const initialTimer = setTimeout(runSweep, initialDelayMs);
  initialTimer.unref?.();

  const periodicTimer = setInterval(runSweep, intervalMs);
  periodicTimer.unref?.();

  return {
    stop() {
      clearTimeout(initialTimer);
      clearInterval(periodicTimer);
    }
  };
}

export default {
  processSubscriptionExpiryReminders,
  startSubscriptionReminderScheduler
};

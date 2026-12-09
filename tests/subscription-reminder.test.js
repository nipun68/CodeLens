import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('Subscription expiry reminder emails dispatch 3-5 days before ending and deduplicate per billing cycle', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-sub-reminder-'));
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = '';
  process.env.DATA_FILE = path.join(dir, 'state.json');

  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const { connectStore, createAccount, saasStore } = await import('../server/models/index.js');
  const { clearSentEmailLog, getSentEmailLog } = await import('../server/email.js');
  const { processSubscriptionExpiryReminders } = await import('../server/services/subscriptionReminderService.js');

  await connectStore();
  clearSentEmailLog();

  const now = new Date('2026-12-09T10:00:00Z');
  const dayMs = 86400000;

  // 1. User expiring in 4 days (within 3-5 day reminder window) -> SHOULD receive reminder
  const expiringUser = await createAccount({
    email: 'expiring@gmail.com',
    emailVerified: true,
    state: { profile: { name: 'Riya Sharma' } }
  });
  await saasStore.upsertUserSubscription(expiringUser._id, {
    planId: 'pro_monthly',
    tier: 'pro',
    status: 'active',
    interval: 'monthly',
    provider: 'razorpay',
    currentPeriodStart: new Date(now.getTime() - 26 * dayMs),
    currentPeriodEnd: new Date(now.getTime() + 4 * dayMs),
    cancelAtPeriodEnd: false
  });

  // 2. User expiring in 3 days with cancelAtPeriodEnd=true -> SHOULD receive reminder
  const cancellingUser = await createAccount({
    email: 'cancelling@gmail.com',
    emailVerified: true,
    state: { profile: { name: 'Kabir Mehta' } }
  });
  await saasStore.upsertUserSubscription(cancellingUser._id, {
    planId: 'pro_max_monthly',
    tier: 'pro_max',
    status: 'active',
    interval: 'monthly',
    provider: 'razorpay',
    currentPeriodStart: new Date(now.getTime() - 27 * dayMs),
    currentPeriodEnd: new Date(now.getTime() + 3 * dayMs),
    cancelAtPeriodEnd: true
  });

  // 3. User expiring in 14 days (outside 5-day window) -> should NOT receive reminder
  const farUser = await createAccount({
    email: 'far@gmail.com',
    emailVerified: true,
    state: { profile: { name: 'Far User' } }
  });
  await saasStore.upsertUserSubscription(farUser._id, {
    planId: 'pro_monthly',
    tier: 'pro',
    status: 'active',
    interval: 'monthly',
    provider: 'razorpay',
    currentPeriodEnd: new Date(now.getTime() + 14 * dayMs)
  });

  // 4. Already expired subscription -> should NOT receive reminder
  const expiredUser = await createAccount({
    email: 'expired@gmail.com',
    emailVerified: true,
    state: { profile: { name: 'Expired User' } }
  });
  await saasStore.upsertUserSubscription(expiredUser._id, {
    planId: 'pro_monthly',
    tier: 'pro',
    status: 'active',
    interval: 'monthly',
    provider: 'razorpay',
    currentPeriodEnd: new Date(now.getTime() - 1 * dayMs)
  });

  // 5. Guest account without email -> should be skipped safely
  const guestUser = await createAccount({ email: null });
  await saasStore.upsertUserSubscription(guestUser._id, {
    planId: 'pro_monthly',
    tier: 'pro',
    status: 'active',
    interval: 'monthly',
    provider: 'demo',
    currentPeriodEnd: new Date(now.getTime() + 4 * dayMs)
  });

  const firstRun = await processSubscriptionExpiryReminders({ now });
  assert.equal(firstRun.checked, 3);
  assert.equal(firstRun.sent, 2);
  assert.equal(firstRun.skipped, 1);
  assert.equal(firstRun.failed, 0);

  const emails = getSentEmailLog();
  assert.equal(emails.length, 2);

  const riyaMail = emails.find(e => e.to === 'expiring@gmail.com');
  assert.ok(riyaMail, 'Expected reminder email for user expiring in 4 days');
  assert.match(riyaMail.subject, /CodeLens Pro subscription ends in 4 days/);
  assert.match(riyaMail.text, /Riya Sharma/);
  assert.match(riyaMail.text, /#subscription/);

  const kabirMail = emails.find(e => e.to === 'cancelling@gmail.com');
  assert.ok(kabirMail, 'Expected reminder email for user expiring in 3 days');
  assert.match(kabirMail.subject, /CodeLens Pro Max subscription ends in 3 days/);
  assert.match(kabirMail.text, /Cancellation at period end/i);

  // Verify EmailDeliveryLog persisted as sent
  const logs = await saasStore.listEmailDeliveryLogs({ accountId: expiringUser._id });
  assert.equal(logs[0].templateType, 'subscription_expiry_reminder');
  assert.equal(logs[0].status, 'sent');

  // Running sweep again on the same day or next day for same period deduplicates
  const secondRun = await processSubscriptionExpiryReminders({
    now: new Date(now.getTime() + 1 * dayMs)
  });
  assert.equal(secondRun.sent, 0);
  assert.equal(secondRun.skipped, 3);
  assert.equal(getSentEmailLog().length, 2);
});

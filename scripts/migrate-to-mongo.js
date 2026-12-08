import 'dotenv/config';
import mongoose from 'mongoose';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  Account,
  OtpChallenge,
  PasswordReset
} from '../server/store.js';
import {
  UserSubscription,
  SubscriptionPlan,
  SubscriptionOrder,
  PaymentTransaction,
  WebhookEvent,
  AiUsage,
  AiConversation,
  InvoiceRecord,
  EmailDeliveryLog,
  LearningGoal
} from '../server/models/saasModels.js';

async function migrate() {
  console.log('=== CODELENS MONGODB DATA MIGRATION ===');
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('ERROR: MONGODB_URI is not set in environment or .env');
    process.exit(1);
  }

  console.log('Connecting to MongoDB Atlas (dbName: codelens)...');
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 15000,
    dbName: 'codelens'
  });
  console.log('Connected successfully to database:', mongoose.connection.name);

  // Clean up any existing documents that have explicit { email: null } to respect sparse index
  console.log('Normalizing null emails in existing accounts collection...');
  await Account.collection.updateMany({ email: null }, { $unset: { email: 1 } });

  const dataPath = path.resolve('data/devpulse.json');
  console.log('Reading local data from:', dataPath);
  let raw;
  try {
    raw = JSON.parse(await readFile(dataPath, 'utf8'));
  } catch (err) {
    console.error('Failed to read devpulse.json:', err.message);
    process.exit(1);
  }

  // 1. Accounts
  const accounts = raw.accounts ? Object.values(raw.accounts).filter(Boolean) : [];
  console.log(`\nMigrating ${accounts.length} accounts...`);
  let accountsUpserted = 0;
  for (const acc of accounts) {
    if (!acc._id) continue;
    const setFields = {
      password: acc.password || null,
      state: acc.state || {},
      stripeCustomerId: acc.stripeCustomerId || null,
      emailVerified: acc.emailVerified ?? false,
      verifiedAt: acc.verifiedAt ? new Date(acc.verifiedAt) : null,
      welcomeSent: acc.welcomeSent ?? false,
      welcomeSentAt: acc.welcomeSentAt ? new Date(acc.welcomeSentAt) : null,
      tokenVersion: acc.tokenVersion ?? 0,
      oauth: acc.oauth || {}
    };
    const updateOps = {
      $set: setFields,
      $setOnInsert: { _id: acc._id }
    };
    if (acc.email) {
      setFields.email = acc.email;
    } else {
      updateOps.$unset = { email: 1 };
    }

    // If account with email exists, update it. If not, match by _id
    const filter = acc.email ? { email: acc.email } : { _id: acc._id };
    await Account.updateOne(
      filter,
      updateOps,
      { upsert: true }
    );
    accountsUpserted++;
  }
  console.log(`Successfully migrated ${accountsUpserted} accounts.`);

  // 2. OTP Challenges
  const otps = raw.otps ? Object.values(raw.otps).filter(Boolean) : [];
  console.log(`\nMigrating ${otps.length} OTP challenges...`);
  let otpsUpserted = 0;
  for (const o of otps) {
    if (!o._id) continue;
    await OtpChallenge.updateOne(
      { _id: o._id },
      {
        $set: {
          email: o.email,
          hashedOtp: o.hashedOtp,
          purpose: o.purpose || 'registration',
          attempts: o.attempts || 0,
          expiresAt: o.expiresAt ? new Date(o.expiresAt) : new Date(Date.now() + 600000),
          resendCooldownUntil: o.resendCooldownUntil ? new Date(o.resendCooldownUntil) : null,
          verified: o.verified ?? false
        },
        $setOnInsert: { _id: o._id }
      },
      { upsert: true }
    );
    otpsUpserted++;
  }
  console.log(`Upserted ${otpsUpserted} OTP challenges.`);

  // 3. Password Resets
  const resets = raw.passwordResets ? Object.values(raw.passwordResets).filter(Boolean) : [];
  console.log(`\nMigrating ${resets.length} password resets...`);
  let resetsUpserted = 0;
  for (const r of resets) {
    if (!r._id) continue;
    await PasswordReset.updateOne(
      { _id: r._id },
      {
        $set: {
          email: r.email,
          hashedToken: r.hashedToken,
          hashedCode: r.hashedCode,
          attempts: r.attempts || 0,
          expiresAt: r.expiresAt ? new Date(r.expiresAt) : new Date(Date.now() + 600000),
          used: r.used ?? false
        },
        $setOnInsert: { _id: r._id }
      },
      { upsert: true }
    );
    resetsUpserted++;
  }
  console.log(`Upserted ${resetsUpserted} password resets.`);

  // 4. Subscriptions
  const subs = raw.subscriptions ? Object.values(raw.subscriptions).filter(Boolean) : [];
  console.log(`\nMigrating ${subs.length} user subscriptions...`);
  let subsUpserted = 0;
  for (const s of subs) {
    if (!s.accountId) continue;
    const { _id, ...rest } = s;
    await UserSubscription.updateOne(
      { accountId: s.accountId },
      {
        $set: {
          ...rest,
          currentPeriodStart: s.currentPeriodStart ? new Date(s.currentPeriodStart) : null,
          currentPeriodEnd: s.currentPeriodEnd ? new Date(s.currentPeriodEnd) : null,
          gracePeriodEnd: s.gracePeriodEnd ? new Date(s.gracePeriodEnd) : null,
          cancelledAt: s.cancelledAt ? new Date(s.cancelledAt) : null
        },
        $setOnInsert: { _id: _id || s.accountId }
      },
      { upsert: true }
    );
    subsUpserted++;
  }
  console.log(`Upserted ${subsUpserted} subscriptions.`);

  // 5. Subscription Plans
  const plans = raw.subscriptionPlans ? Object.values(raw.subscriptionPlans).filter(Boolean) : [];
  console.log(`\nMigrating ${plans.length} subscription plans...`);
  let plansUpserted = 0;
  for (const p of plans) {
    if (!p.planId) continue;
    const { _id, ...rest } = p;
    await SubscriptionPlan.updateOne(

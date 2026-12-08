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
      { planId: p.planId },
      {
        $set: rest,
        $setOnInsert: { _id: _id || p.planId }
      },
      { upsert: true }
    );
    plansUpserted++;
  }
  console.log(`Upserted ${plansUpserted} subscription plans.`);

  // 6. Subscription Orders
  const orders = raw.subscriptionOrders ? Object.values(raw.subscriptionOrders).filter(Boolean) : [];
  console.log(`\nMigrating ${orders.length} orders...`);
  let ordersUpserted = 0;
  for (const o of orders) {
    if (!o.orderId) continue;
    const { _id, ...rest } = o;
    await SubscriptionOrder.updateOne(
      { orderId: o.orderId },
      {
        $set: {
          ...rest,
          expiresAt: o.expiresAt ? new Date(o.expiresAt) : null,
          paidAt: o.paidAt ? new Date(o.paidAt) : null
        },
        $setOnInsert: { _id: _id || o.orderId }
      },
      { upsert: true }
    );
    ordersUpserted++;
  }
  console.log(`Upserted ${ordersUpserted} orders.`);

  // 7. Payment Transactions
  const txs = raw.paymentTransactions ? Object.values(raw.paymentTransactions).filter(Boolean) : [];
  console.log(`\nMigrating ${txs.length} transactions...`);
  let txsUpserted = 0;
  for (const t of txs) {
    if (!t.transactionId) continue;
    const { _id, ...rest } = t;
    await PaymentTransaction.updateOne(
      { transactionId: t.transactionId },
      {
        $set: rest,
        $setOnInsert: { _id: _id || t.transactionId }
      },
      { upsert: true }
    );
    txsUpserted++;
  }
  console.log(`Upserted ${txsUpserted} transactions.`);

  // 8. AI Usage
  const aiUsages = raw.aiUsage ? Object.values(raw.aiUsage).filter(Boolean) : [];
  console.log(`\nMigrating ${aiUsages.length} AI usage records...`);
  let usagesUpserted = 0;
  for (const u of aiUsages) {
    if (!u.accountId || !u.assistantType || !u.periodKey) continue;
    const { _id, ...rest } = u;
    await AiUsage.updateOne(
      { accountId: u.accountId, assistantType: u.assistantType, periodKey: u.periodKey },
      {
        $set: {
          ...rest,
          resetAt: u.resetAt ? new Date(u.resetAt) : null
        },
        $setOnInsert: { _id: _id || `${u.accountId}:${u.assistantType}:${u.periodKey}` }
      },
      { upsert: true }
    );
    usagesUpserted++;
  }
  console.log(`Upserted ${usagesUpserted} AI usage records.`);

  // 9. AI Conversations
  const convs = raw.aiConversations ? Object.values(raw.aiConversations).filter(Boolean) : [];
  console.log(`\nMigrating ${convs.length} AI conversations...`);
  let convsUpserted = 0;
  for (const c of convs) {
    if (!c.conversationId) continue;
    const { _id, ...rest } = c;
    await AiConversation.updateOne(
      { conversationId: c.conversationId },
      {
        $set: rest,
        $setOnInsert: { _id: _id || c.conversationId }
      },
      { upsert: true }
    );
    convsUpserted++;
  }
  console.log(`Upserted ${convsUpserted} AI conversations.`);

  // 10. Invoices
  const invoices = raw.invoiceRecords ? Object.values(raw.invoiceRecords).filter(Boolean) : [];
  console.log(`\nMigrating ${invoices.length} invoices...`);
  let invoicesUpserted = 0;
  for (const inv of invoices) {
    if (!inv.invoiceNumber) continue;
    const { _id, ...rest } = inv;
    await InvoiceRecord.updateOne(
      { invoiceNumber: inv.invoiceNumber },
      {
        $set: {
          ...rest,
          billingPeriodStart: inv.billingPeriodStart ? new Date(inv.billingPeriodStart) : null,
          billingPeriodEnd: inv.billingPeriodEnd ? new Date(inv.billingPeriodEnd) : null,
          issuedAt: inv.issuedAt ? new Date(inv.issuedAt) : new Date()
        },
        $setOnInsert: { _id: _id || inv.invoiceNumber }
      },
      { upsert: true }
    );
    invoicesUpserted++;
  }
  console.log(`Upserted ${invoicesUpserted} invoices.`);

  // 11. Learning Goals
  const goals = raw.learningGoals ? Object.values(raw.learningGoals).filter(Boolean) : [];
  console.log(`\nMigrating ${goals.length} learning goals...`);
  let goalsUpserted = 0;
  for (const g of goals) {
    if (!g.accountId) continue;
    const { _id, ...rest } = g;
    await LearningGoal.updateOne(
      { accountId: g.accountId },
      {
        $set: rest,
        $setOnInsert: { _id: _id || g.accountId }
      },
      { upsert: true }
    );
    goalsUpserted++;
  }
  console.log(`Upserted ${goalsUpserted} learning goals.`);

  // VERIFY TARGET USER
  console.log('\n======================================================');
  console.log('VERIFYING TARGET USER: kalrakrishna228@gmail.com');
  console.log('======================================================');
  const targetUser = await Account.findOne({ email: 'kalrakrishna228@gmail.com' }).lean();
  if (targetUser) {
    console.log('>>> SUCCESS: USER FOUND IN MONGODB ATLAS (codelens database) <<<');
    console.log('Account ID:     ', targetUser._id);
    console.log('Email:          ', targetUser.email);
    console.log('Name:           ', targetUser.state?.profile?.name);
    console.log('Handle:         ', targetUser.state?.profile?.handle);
    console.log('Email Verified: ', targetUser.emailVerified);
    console.log('Verified At:    ', targetUser.verifiedAt);
    console.log('Topics:         ', targetUser.state?.topics?.map(t => t.name).join(', '));
    console.log('Snippets count: ', targetUser.state?.snippets?.length);
    console.log('Subscription:   ', JSON.stringify(targetUser.state?.subscription));
  } else {
    console.error('ERROR: Target user kalrakrishna228@gmail.com was not found in MongoDB!');
  }

  // Summary counts in DB
  console.log('\n--- CURRENT MONGODB ATLAS DOCUMENT COUNTS ---');
  const collections = await mongoose.connection.db.listCollections().toArray();
  for (const col of collections) {
    const count = await mongoose.connection.db.collection(col.name).countDocuments();
    console.log(`Collection "${col.name}": ${count} documents`);
  }

  await mongoose.disconnect();
  console.log('\nMigration complete! Disconnected from MongoDB.');
}

migrate().catch(err => {
  console.error('Migration failed:', err);
  process.exit(1);
});

import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import Stripe from 'stripe';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// MVC Architectural Layers
import { connectStore, isMongoConnected, saasStore } from './models/index.js';
import { setStorageMode } from './controllers/healthController.js';
import { handleWebhook, handleRazorpayWebhook } from './controllers/billingController.js';
import { createApiRouter } from './routes/index.js';
import { getPlansConfig } from './config/plans.js';
import { getBillingConfig, assertRazorpayConfig } from './config/billingConfig.js';
import { validateStartupEnv } from './config/envValidation.js';
import { initTelemetry, getTelemetryStatus, telemetryService } from './services/telemetryService.js';
import { startSubscriptionReminderScheduler } from './services/subscriptionReminderService.js';
import {
  helmetMiddleware,
  corsSecurityMiddleware,
  apiLimiter,
  webhookLimiter,
  extractSession,
  apiNotFoundHandler,
  centralizedErrorHandler,
  production,
  secret
} from './middleware/index.js';

// Environment & Security Validation
const startupEnvCheck = validateStartupEnv(process.env);
if (production && (!process.env.JWT_SECRET || secret.length < 32 || secret.includes('replace-this'))) {
  throw new Error('Set a strong JWT_SECRET before deploying.');
}
if (production && !startupEnvCheck.valid) {
  throw new Error(`Invalid production environment configuration: ${startupEnvCheck.errors.join(' | ')}`);
}
if (!production && process.env.NODE_ENV !== 'test' && startupEnvCheck.warnings.length > 0) {
  for (const warning of startupEnvCheck.warnings) {
    console.warn(`[Env Config Warning] ${warning}`);
  }
}

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const billingConfig = getBillingConfig();
const appUrl = billingConfig.appUrl;
const apiBaseUrl = billingConfig.apiBaseUrl;
const demoBilling = billingConfig.demoBilling;

if (production && billingConfig.razorpay.enabled && process.env.RAZORPAY_FAIL_FAST !== 'false') {
  assertRazorpayConfig(process.env, { requireWebhookSecret: true });
}

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY !== undefined && process.env.TRUST_PROXY !== '') {
  const raw = process.env.TRUST_PROXY.trim().toLowerCase();
  app.set('trust proxy', raw === 'true' ? 1 : raw === 'false' ? 0 : Number.isInteger(Number(raw)) ? Number(raw) : process.env.TRUST_PROXY);
} else if (production) {
  app.set('trust proxy', 1);
}

// Security headers (Helmet)
app.use(helmetMiddleware);

// Initialize database/store & telemetry concurrently so HTTP port binds immediately and avoids Vite ECONNREFUSED
let storageMode = 'initializing';
let startupError = null;
const storeReady = (async () => {
  await initTelemetry();
  const mode = await connectStore();
  storageMode = mode;
  setStorageMode(mode);
  await saasStore.syncSubscriptionPlans(getPlansConfig().list);
  return mode;
})().catch((err) => {
  startupError = err;
  throw err;
});

app.use('/api', async (req, res, next) => {
  if (startupError) {
    return next(startupError);
  }
  try {
    await storeReady;
    next();
  } catch (err) {
    next(err);
  }
});

// Webhooks require raw unparsed body for cryptographic HMAC signature verification before JSON parser
app.post('/api/billing/webhook', webhookLimiter, express.raw({ type: 'application/json', limit: '64kb' }), (req, res, next) => {
  return handleWebhook(req, res, next, stripe);
});
app.post('/api/payments/webhook', webhookLimiter, express.raw({ type: 'application/json', limit: '64kb' }), (req, res, next) => {
  return handleRazorpayWebhook(req, res, next);
});

// JSON body parsing and Cookie parsing
app.use(express.json({ limit: '150kb' }));
app.use(cookieParser());

// Rate limiting & CORS security for API endpoints
app.use('/api', apiLimiter);
app.use('/api', corsSecurityMiddleware);

// Extract user session identity from cookie or bearer token
app.use(extractSession);

// Mount Master API Router (Health, Auth, Workspace, Snippets, Execution, Analyze, Billing)
app.use('/api', createApiRouter({ stripe, demoBilling, appUrl, apiBaseUrl }));

// Catch-all structured JSON 404 handler for unrecognized /api routes
app.use('/api', apiNotFoundHandler);

// Static frontend distribution
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientDist = path.join(root, 'client', 'dist');
const distPath = fs.existsSync(clientDist) ? clientDist : path.join(root, 'dist');
app.use(express.static(distPath));
app.get('/{*path}', (req, res) => res.sendFile(path.join(distPath, 'index.html')));

// Centralized error handling middleware
app.use(centralizedErrorHandler);

// Server startup — bind port immediately while storeReady completes
const port = Number(process.env.PORT) || 3001;
const server = app.listen(port);

let reminderScheduler = null;

server.on('listening', async () => {
  try {
    await storeReady;
    if (process.env.NODE_ENV !== 'test') {
      reminderScheduler = startSubscriptionReminderScheduler();
    }
    const billingLabel = billingConfig.razorpay.configured
      ? `Razorpay (${billingConfig.razorpay.mode})`
      : stripe
        ? 'Stripe'
        : demoBilling
          ? 'demo (no payments)'
          : 'unavailable';
    const monitoringStatus = getTelemetryStatus();
    const monitoringLabel = monitoringStatus.active ? `AppInsights (${monitoringStatus.cloudRole})` : `AppInsights (${monitoringStatus.reason})`;
    console.log(`DevPulse API: http://localhost:${server.address().port} | ${storageMode} | Billing: ${billingLabel} | Monitoring: ${monitoringLabel}`);
    if (!process.env.JWT_SECRET) {
      console.warn('Development session secret is temporary. Set JWT_SECRET in .env to keep sessions across server restarts.');
    }
  } catch (err) {
    console.error('Database initialization failed:', err.message);
    server.close(() => process.exit(1));
  }
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Cannot start DevPulse API: port ${port} is already in use. Stop the other server or set PORT to a free port.`);
  } else {
    console.error('Cannot start DevPulse API:', error);
  }
  process.exitCode = 1;
});

// Graceful process termination (SIGTERM, SIGINT)
const gracefulShutdown = async (signal) => {
  console.log(`[Shutdown] Received ${signal}. Closing HTTP server gracefully...`);
  reminderScheduler?.stop?.();
  server.close(async () => {
    console.log('[Shutdown] HTTP server closed.');
    try {
      telemetryService.client?.flush?.();
    } catch {}
    if (isMongoConnected()) {
      try {
        const mongoose = (await import('mongoose')).default;
        await mongoose.disconnect();
        console.log('[Shutdown] MongoDB connection closed.');
      } catch (err) {
        console.error('[Shutdown Error] Error disconnecting MongoDB:', err.message);
      }
    }
    process.exit(0);
  });
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

export default app;

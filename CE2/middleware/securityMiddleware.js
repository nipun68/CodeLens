import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

const production = process.env.NODE_ENV === 'production';
const defaultFrontendUrl = process.env.FRONTEND_URL || process.env.APP_URL || (!production ? 'http://localhost:5173' : '');

function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGIN || defaultFrontendUrl;
  return String(raw || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(orig => {
      try {
        return new URL(orig).origin;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export const helmetMiddleware = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'wasm-unsafe-eval'", 'https://checkout.razorpay.com'],
      workerSrc: ["'self'", 'blob:'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'https:', 'data:'],
      mediaSrc: ["'self'", 'blob:'],
      frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
      connectSrc: ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com', 'wss://*.stt.speech.microsoft.com', 'https://*.stt.speech.microsoft.com']
    }
  },
  crossOriginEmbedderPolicy: false
});

export const corsSecurityMiddleware = (req, res, next) => {
  const origin = req.headers.origin;
  const allowedOrigins = getAllowedOrigins();

  const isOriginAllowed = (reqOrigin) => {
    try {
      const parsedOrigin = new URL(reqOrigin).origin;
      if (allowedOrigins.includes(parsedOrigin)) {
        return true;
      }
      if (!production) {
        const reqUrl = new URL(reqOrigin);
        return reqUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(reqUrl.hostname);
      }
      return false;
    } catch {
      return false;
    }
  };

  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Idempotency-Key');
  }

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const allowedOrigin = !origin || isOriginAllowed(origin);
    if (!allowedOrigin) {
      return res.status(403).json({ error: 'This request origin is not allowed.' });
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      return res.status(403).json({ error: 'Cross-site request blocked.' });
    }
  }

  next();
};

export const apiLimiter = rateLimit({
  windowMs: 60000,
  limit: 160,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a minute.' }
});

export const executionLimiter = rateLimit({
  windowMs: 60000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Execution limit reached. Please wait a minute.' }
});

export const checkoutLimiter = rateLimit({
  windowMs: 60000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many checkout requests. Please wait a moment.' }
});

export const webhookLimiter = rateLimit({
  windowMs: 60000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Webhook rate limit exceeded.' }
});

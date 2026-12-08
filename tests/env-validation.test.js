import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { getEnvironmentAudit, validateStartupEnv } from '../server/config/envValidation.js';
import { createAuthRouter } from '../server/auth.js';

describe('Environment Validation, Secret Safety & Dynamic URL Resolution', () => {
  it('validates production environment requirements without false positives or leaked secrets', () => {
    const prodOk = validateStartupEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-strong-random-secret-key-at-least-32-chars',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/codelens',
      FRONTEND_URL: 'https://codelens.example.com',
      BACKEND_URL: 'https://api.codelens.example.com',
      ALLOWED_ORIGIN: 'https://codelens.example.com',
      RAG_ENABLED: 'false',
      RAZORPAY_ENABLED: 'false'
    });
    assert.equal(prodOk.valid, true);
    assert.equal(prodOk.errors.length, 0);

    const serializedAudit = JSON.stringify(prodOk.audit);
    assert.equal(serializedAudit.includes('a-very-strong-random-secret'), false);
    assert.equal(serializedAudit.includes('mongodb+srv'), false);

    const prodBad = validateStartupEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'replace-this-with-a-long-random-secret',
      MONGODB_URI: '',
      FRONTEND_URL: 'http://localhost:5173',
      BACKEND_URL: 'http://api.codelens.example.com'
    });
    assert.equal(prodBad.valid, false);
    assert.ok(prodBad.errors.some(e => e.includes('JWT_SECRET')));
    assert.ok(prodBad.errors.some(e => e.includes('MONGODB_URI')));
    assert.ok(prodBad.errors.some(e => e.includes('FRONTEND_URL')));
    assert.ok(prodBad.errors.some(e => e.includes('BACKEND_URL')));
  });

  it('produces boolean-only readiness flags in getEnvironmentAudit', () => {
    const audit = getEnvironmentAudit({
      NODE_ENV: 'development',
      JWT_SECRET: '0123456789abcdef0123456789abcdef',
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsec'
    });
    assert.equal(audit.auth.jwtStrong, true);
    assert.equal(audit.auth.oauth.google, true);
    assert.equal(audit.auth.oauth.github, false);
    assert.equal(audit.auth.oauth.linkedin, false);
  });

  it('honors explicit OAuth callback URL env overrides and apiBaseUrl fallback', async () => {
    const prevId = process.env.GOOGLE_CLIENT_ID;
    const prevSecret = process.env.GOOGLE_CLIENT_SECRET;
    const prevCb = process.env.GOOGLE_CALLBACK_URL;
    process.env.GOOGLE_CLIENT_ID = 'test-gid';
    process.env.GOOGLE_CLIENT_SECRET = 'test-gsec';
    process.env.GOOGLE_CALLBACK_URL = 'https://api.example.com/api/auth/google/callback';

    const app = express();
    app.use('/api/auth', createAuthRouter({
      secret: '0123456789abcdef0123456789abcdef',
      production: false,
      appUrl: 'https://frontend.example.com',
      apiBaseUrl: 'https://fallback-api.example.com',
      publicAccount: a => a,
      token: () => {},
      fail: (m, s = 400) => { throw Object.assign(new Error(m), { status: s }); },
      text: v => v
    }));

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/auth/google`, { redirect: 'manual' });
      assert.equal(res.status, 302);
      const location = res.headers.get('location');
      assert.ok(location.includes(encodeURIComponent('https://api.example.com/api/auth/google/callback')));
    } finally {
      server.close();
      if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID; else process.env.GOOGLE_CLIENT_ID = prevId;
      if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET; else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
      if (prevCb === undefined) delete process.env.GOOGLE_CALLBACK_URL; else process.env.GOOGLE_CALLBACK_URL = prevCb;
    }
  });
});

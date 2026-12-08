# CodeLens — Troubleshooting Guide

This guide covers common runtime, execution, AI, authentication, PayPort payment, and deployment issues verified in the CodeLens repository.

---

## 1. Code Execution & Judge0 Issues

### `Code execution is not configured` / HTTP `503`
- **Cause**: `JUDGE0_URL` is missing or invalid in `.env` (production requires `https://`; `http://` is permitted only for `localhost`/`127.0.0.1`).
- **Solution**:
  1. Set a valid `JUDGE0_URL` in `.env`.
  2. If using RapidAPI or `api.onlinecompiler.io`, set `JUDGE0_API_KEY`, `JUDGE0_AUTH_HEADER` (`X-Auth-Token` or `X-RapidAPI-Key`), and `JUDGE0_API_HOST` if required.
  3. Restart the backend (`npm run dev` or `npm start`). Note that JavaScript continues running in-browser inside Studio even without `JUDGE0_URL`.

### `Could not connect to the configured execution provider` (`502`) or `timed out` (`504`)
- **Cause**: Judge0 host is unreachable, rate-limited (`429` → mapped to `503`), or execution exceeded the `45s` outer deadline / `5s` CPU limit / `8s` wall limit.
- **Solution**: Check `JUDGE0_URL` network reachability, optimize infinite loops or heavy recursion in user code, and verify source (`≤ 30 KB`) and `stdin` (`≤ 10 KB`) limits.

---

## 2. AI Assistants (Azure AI Foundry, Quotas & Application Insights)

### `AI_QUOTA_EXHAUSTED` / HTTP `429`
- **Cause**: The user exhausted the shared quota pool (`AI_FREE_QUOTA=2` on Free, `AI_PRO_QUOTA=200` on Pro) across **XYZ Help Bot + AI Mentor** for the active UTC reset period.
- **Debugging**: Check remaining quota and reset timestamp in the **AI Usage Indicator** (`#mentor` or XYZ drawer header). Upgrade to Pro or wait for the next UTC period reset (`monthly`, `daily`, or `yearly` per `AI_*_PERIOD`).

### `AI_UNAVAILABLE` (`503`) / `AI_MALFORMED_RESPONSE` (`502`) / `AI_TIMEOUT` (`504`)
- **Cause**: `AI_ENABLED` is `false`, `FOUNDRY_PROJECT_ENDPOINT` / `FOUNDRY_API_KEY` / `FOUNDRY_MODEL_DEPLOYMENT` is missing or misconfigured, or the deployed Azure model rejected `max_tokens` vs `max_completion_tokens` / exhausted reasoning tokens.
- **Debugging**:
  1. Call `GET /api/ai/health` (or `GET /api/health`) to inspect `ai.configured`, `ai.endpointValid`, `ai.deploymentValid`, and `monitoring`.
  2. Check backend JSON diagnostic logs (`event: "ai_provider_diagnostic"` and `"ai_request"`).
  3. Adjust `FOUNDRY_TOKEN_PARAM` (`auto` / `max_completion_tokens`), `FOUNDRY_TEMPERATURE_MODE`, or `FOUNDRY_REASONING_EFFORT` in `.env` for GPT-5 / reasoning models.

### Application Insights Live Metrics shows `"Not available: couldn't connect to your application"`
- **Solution**: Verify `APPLICATIONINSIGHTS_ENABLED=true`, valid `APPLICATIONINSIGHTS_CONNECTION_STRING` in `.env`, outbound HTTPS port `443` access, and confirm `GET /api/health` reports `monitoring.active: true`.

---

## 3. Authentication, OTP & Emails

### Not receiving OTP verification or Password Reset emails
- **Cause**: `GMAIL_APP_PASSWORD` / SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) are not configured, or resend cooldown is active.
- **Solution**: Wait for the resend cooldown timer, check spam/junk folders, and verify SMTP credentials in `.env`. OTP codes expire after `10` minutes (`OTP_EXPIRY_MINUTES`); password reset links/codes expire after `15` minutes.

### Session keeps logging out or returns `401 Your session expired`
- **Cause**: In development without `JWT_SECRET`, an ephemeral random secret is generated on every restart (`server/middleware/authMiddleware.js`), invalidating cookies when the server reloads; or a user changed their password, incrementing `tokenVersion`.
- **Solution**: Set a persistent `JWT_SECRET` (32+ characters) in `.env` and sign in again.

---

## 4. Razorpay Payments, Webhooks & Invoices

### Checkout fails with `RAZORPAY_INR_REQUIRED` (`400`) or `RAZORPAY_NOT_CONFIGURED` (`503`)
- **Cause**: Razorpay keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) are missing from `.env`, or `BILLING_CURRENCY` is not set to `INR`.
- **Solution**: Set `BILLING_CURRENCY=INR`, `PRO_MONTHLY_PRICE_MINOR=49900`, `PRO_YEARLY_PRICE_MINOR=478800`, `PRO_MAX_MONTHLY_PRICE_MINOR=99900`, `PRO_MAX_YEARLY_PRICE_MINOR=958800`, plus valid Razorpay Test or Live keys in `.env`.

### Payment stays `PENDING` on `/billing?orderId=...` after paying in Razorpay
- **Causes & Fixes**:
  1. **Webhook URL mismatch**: In the Razorpay Dashboard → Webhooks, verify the webhook URL points to `<BACKEND_URL>/api/payments/webhook` and subscribes to `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, and `refund.processed`.
  2. **Webhook secret mismatch (`400 INVALID_WEBHOOK_SIGNATURE`)**: Ensure CodeLens `RAZORPAY_WEBHOOK_SECRET` matches your Razorpay Dashboard webhook secret exactly.
  3. **Manual Refresh**: Click **Refresh** on `/billing?orderId=...` — CodeLens queries `GET /api/payments/status/:orderId` to reconcile captured/failed payments via the official Razorpay SDK.

### Server exits immediately on startup in `NODE_ENV=production` with `RAZORPAY_NOT_CONFIGURED`
- **Cause**: Fail-fast validation (`assertRazorpayConfig()` in `server/config/billingConfig.js`) detected missing Razorpay keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) or non-HTTPS `FRONTEND_URL`/`BACKEND_URL` while `NODE_ENV=production` and `RAZORPAY_ENABLED=true`.
- **Solution**: Configure valid `https://` URLs (`FRONTEND_URL`, `BACKEND_URL`) and all three Razorpay credentials in hosting environment settings.

### `Invoice not found` (`404`) when downloading PDF
- **Cause**: Only the owning authenticated user can download their invoice (`/api/billing/invoices/:invoiceNumber/pdf`), or the order has not reached verified `SUCCESS` yet (`FAILED`/`EXPIRED`/`CANCELLED` orders intentionally issue no invoice).

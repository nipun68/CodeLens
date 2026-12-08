# Deployment & Environment Configuration

## Complete Environment Variable Reference

See [`.env.example`](../.env.example) for the complete template. Key groups:

- **Core & Database**: `PORT`, `NODE_ENV`, `APP_URL`, `API_BASE_URL`, `MONGODB_URI` (required in production), `JWT_SECRET` (32+ random chars required in production).
- **Azure AI Foundry**: `AI_ENABLED`, `FOUNDRY_PROJECT_ENDPOINT`, `FOUNDRY_API_KEY`, `FOUNDRY_MODEL_DEPLOYMENT`, `FOUNDRY_API_VERSION`, `FOUNDRY_API_MODE`, `FOUNDRY_TOKEN_PARAM`, `FOUNDRY_TEMPERATURE_MODE`, `AI_REQUEST_TIMEOUT_MS`, `AI_MAX_INPUT_TOKENS`, `AI_MAX_OUTPUT_TOKENS`, `AI_MAX_RETRIES`, `AI_CONVERSATION_RETENTION_DAYS`.
- **Azure Monitoring (Application Insights)**: `APPLICATIONINSIGHTS_ENABLED`, `APPLICATIONINSIGHTS_CONNECTION_STRING`, `APPINSIGHTS_ROLE_NAME`.
- **Plan & Quota Policy**: `PLAN_CONFIG_VERSION`, `BILLING_CURRENCY` (`INR`), `PRO_MONTHLY_PRICE_MINOR`, `PRO_YEARLY_PRICE_MINOR`, `PRO_MAX_MONTHLY_PRICE_MINOR`, `PRO_MAX_YEARLY_PRICE_MINOR`, `AI_FREE_QUOTA`, `AI_PRO_QUOTA`, `AI_PRO_MAX_QUOTA`.
- **Razorpay Payment Gateway**: `RAZORPAY_ENABLED`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_WEBHOOK_MAX_AGE_MS`, `RAZORPAY_GRACE_PERIOD_DAYS`.
- **Invoicing & Email**: `BUSINESS_NAME`, `BUSINESS_LEGAL_NAME`, `BUSINESS_ADDRESS`, `BUSINESS_STATE`, `BUSINESS_STATE_CODE`, `BUSINESS_GSTIN`, `TAX_ENABLED`, `TAX_RATE_PERCENT`, `TAX_SAC_CODE`, `BUSINESS_SUPPORT_EMAIL`, `INVOICE_STORAGE_DIR`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`.

## Local Development

```bash
npm install
npm run dev
```

Frontend runs at `http://localhost:5173`, Express API at `http://localhost:3001`.

## Production Deployment Checklist

1. Provision MongoDB Atlas (`MONGODB_URI`) and verify unique/compound indexes are created.
2. Set `NODE_ENV=production`, `APP_URL=https://your-domain.example`, and a 32+ char `JWT_SECRET`.
3. Configure Azure AI Foundry server secrets (`FOUNDRY_PROJECT_ENDPOINT`, `FOUNDRY_API_KEY`, `FOUNDRY_MODEL_DEPLOYMENT`).
4. Set final product pricing (`BILLING_CURRENCY=INR`, `PRO_MONTHLY_PRICE_MINOR`, `PRO_YEARLY_PRICE_MINOR`, `PRO_MAX_MONTHLY_PRICE_MINOR`, `PRO_MAX_YEARLY_PRICE_MINOR`) and business billing details (`BUSINESS_NAME`, `BUSINESS_ADDRESS`, `BUSINESS_GSTIN` only if GST-registered).
5. Configure Razorpay server credentials (`RAZORPAY_ENABLED=true`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) and HTTPS `FRONTEND_URL` / `BACKEND_URL`, then register `${BACKEND_URL}/api/payments/webhook` in the Razorpay Dashboard.
6. Configure verified SMTP credentials (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) for OTP and PDF invoice delivery.
7. Run `npm run build` and `npm start`.

## Unverified Dependencies & Known Limitations

- **Application Insights Connection String**: Live Azure Application Insights ingestion requires setting `APPLICATIONINSIGHTS_CONNECTION_STRING` from your Azure Portal resource; without it, telemetry stays local/safe no-op.
- **Live Razorpay Payments**: Requires live `rzp_live_*` credentials and configured Razorpay webhook endpoint before collecting real customer funds.
- **Judge0 Sandbox Execution**: Python/Java/C++ execution requires a running Judge0 service at `JUDGE0_URL`.

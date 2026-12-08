# CodeLens AI Interview Studio — Production Deployment Runbook

## 1. Required Services & Production Environment
- **MongoDB Replica Set / Atlas (`MONGODB_URI`)**: Must run with replica set / transaction support (`hello.setName` or `isdbgrid`) for atomic quota reservation + interview turn commit and TTL expiry (`expiresAt`, default retention `AI_CONVERSATION_RETENTION_DAYS=90`).
- **Azure AI Foundry (`FOUNDRY_PROJECT_ENDPOINT`, `FOUNDRY_API_KEY`, `FOUNDRY_MODEL_DEPLOYMENT`)**: Strict JSON-schema question generation and qualitative rubric grading (shared Pro/Pro Max quota: `200`/`1000` interactions/month).
- **Judge0 CE (`JUDGE0_URL`)**: Isolated execution for Python, JavaScript, Java, and C++ public & private test cases (`20 exec/min` per account).
- **Azure AI Speech (`AZURE_SPEECH_ENABLED=true`, `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`, optional `AZURE_SPEECH_ENDPOINT`, `AZURE_SPEECH_VOICE`)**: Issues short-lived STS tokens for browser STT and server-synthesized neural TTS (`AZURE_SPEECH_PRO_QUOTA=120`, `AZURE_SPEECH_PRO_MAX_QUOTA=600`).
- **Razorpay Billing (`RAZORPAY_ENABLED`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`)**: Verifies Pro / Pro Max entitlements and raw-body webhook HMAC signatures.
- **Security & Proxy**: Strong `JWT_SECRET` (32+ chars), HTTPS `FRONTEND_URL` & `BACKEND_URL`, explicit `ALLOWED_ORIGIN`, and `TRUST_PROXY=1` when behind Azure Container Apps / NGINX / Cloudflare.

## 2. Build & Verification Gate
1. `npm ci`
2. `npm run build` (emits lazy chunks `vision_bundle-*.js`, `microsoft.cognitiveservices.speech.sdk-*.js`, `/mediapipe/wasm/*`, `/mediapipe/blaze_face_short_range.tflite`, `/monaco/vs/*`).
3. `npm test` (unit, MongoDB persistence, quota, billing, auth, coding, speech, and proctoring suites).
4. `PLAYWRIGHT_CHANNEL=chromium npx playwright test` (complete desktop + mobile E2E suite).
5. `GET /api/health` confirms `storage` is MongoDB, `ai`, `speech`, `billing`, and `monitoring` flags.

## 3. Pre-Deploy Security & CSP Checklist
- Confirm `.env` is excluded from Git and image layers (`git status` clean).
- Confirm Helmet CSP allows `'wasm-unsafe-eval'` (`scriptSrc`) and `wss://*.stt.speech.microsoft.com` (`connectSrc`).
- Confirm HTTPS cookies (`devpulse_session` `httpOnly`, `sameSite=lax`, `secure=true` under `NODE_ENV=production`).

## 4. Rollback Procedure
- Re-deploy previous known-good container/build artifact from `main` or prior tag (`d158402` or preceding phase tag).
- Disable individual subsystems safely without redeploy via env toggles: `AZURE_SPEECH_ENABLED=false` (falls back to text/coding), `AI_ENABLED=false` (falls back to fixed interviews/saved reports). MongoDB `proctoring` and `report.questionFeedback` fields are backward-compatible and ignored safely by older readers.

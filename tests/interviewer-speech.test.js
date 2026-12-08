import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { createApiRouter } from '../server/routes/index.js';
import { extractSession, secret } from '../server/middleware/authMiddleware.js';
import { centralizedErrorHandler } from '../server/middleware/errorMiddleware.js';
import { AccountModel, connectStore, saasModels, saasStore } from '../server/models/index.js';
import { getEnvironmentAudit } from '../server/config/envValidation.js';
import { getSpeechConfig, getSpeechDiagnostics } from '../server/config/speechConfig.js';
import { sanitizeAiOutput } from '../server/services/aiService.js';
import { redactTelemetryValue } from '../server/services/telemetryService.js';
import { AzureSpeechProvider, INTERVIEW_VOICES } from '../server/services/speechProvider.js';
import { clearSpeechCaches } from '../server/services/interviewSpeechService.js';
import { VoiceSessionController } from '../client/src/utils/interviewVoice.js';

test('speech config, diagnostics, and secret scrubbers never expose AZURE_SPEECH_KEY', async () => {
  const secretKey = 'super-secret-azure-speech-key-123456';
  const env = { AZURE_SPEECH_KEY: secretKey, AZURE_SPEECH_REGION: 'eastus', AZURE_SPEECH_ENABLED: 'true' };
  const diag = getSpeechDiagnostics(env);
  assert.equal(diag.configured, true);
  assert.equal(diag.region, 'eastus');
  assert.doesNotMatch(JSON.stringify(diag), /super-secret-azure-speech-key/);

  const audit = getEnvironmentAudit(env);
  assert.equal(audit.speech.configured, true);
  assert.doesNotMatch(JSON.stringify(audit), /super-secret-azure-speech-key/);

  assert.equal(sanitizeAiOutput(`key=${secretKey}`, env), 'key=[REDACTED]');
  assert.equal(redactTelemetryValue(`key=${secretKey}`, env), 'key=[REDACTED]');
  assert.ok(INTERVIEW_VOICES.some(v => v.gender === 'female') && INTERVIEW_VOICES.some(v => v.gender === 'male'));

  const unconfigured = new AzureSpeechProvider({ env: {} });
  await assert.rejects(unconfigured.issueToken(), { code: 'SPEECH_NOT_CONFIGURED', status: 503 });
  await assert.rejects(unconfigured.synthesizeSpeech({ text: 'Hello' }), { code: 'SPEECH_NOT_CONFIGURED', status: 503 });
});

test('AzureSpeechProvider issues tokens, escapes SSML, and maps provider errors cleanly', async () => {
  const captured = [];
  const env = { AZURE_SPEECH_KEY: 'speech-secret-key', AZURE_SPEECH_REGION: 'centralindia' };
  const provider = new AzureSpeechProvider({
    env,
    fetchImpl: async (url, init) => {
      captured.push({ url: String(url), init });
      if (String(url).includes('issueToken')) {
        return new Response('ephemeral-jwt-token', { status: 200 });
      }
      return new Response(Uint8Array.from([1, 2, 3, 4]), { status: 200 });
    }
  });
  const tok = await provider.issueToken();
  assert.equal(tok.token, 'ephemeral-jwt-token');
  assert.equal(tok.region, 'centralindia');
  assert.ok(tok.latencyMs >= 0);

  const tts = await provider.synthesizeSpeech({ text: 'Explain O(n) & <T> complexity.', voiceId: 'en-US-GuyNeural' });
  assert.equal(tts.voiceId, 'en-US-GuyNeural');
  assert.equal(tts.audioBuffer.length, 4);
  assert.match(captured[1].init.body, /Explain O\(n\) &amp; &lt;T&gt; complexity\./);
  await assert.rejects(provider.synthesizeSpeech({ text: 'Hi', voiceId: 'invalid-voice' }), { code: 'INVALID_VOICE' });

  for (const [status, code] of [[401, 'SPEECH_AUTH_ERROR'], [429, 'SPEECH_RATE_LIMITED'], [503, 'SPEECH_UNAVAILABLE']]) {
    const failing = new AzureSpeechProvider({ env, fetchImpl: async () => new Response('fail', { status }) });
    await assert.rejects(failing.issueToken(), { code });
  }
});

test('regional api.cognitive endpoint resolves regional TTS host and custom subdomains resolve /tts path with sanitized diagnostics', async () => {
  const regional = getSpeechConfig({
    AZURE_SPEECH_KEY: 'secret-key-val',
    AZURE_SPEECH_REGION: 'uaenorth',
    AZURE_SPEECH_ENDPOINT: 'https://uaenorth.api.cognitive.microsoft.com/',
    AZURE_SPEECH_VOICE: 'en-US-JennyNeural'
  });
  assert.equal(regional.stsUrl, 'https://uaenorth.api.cognitive.microsoft.com/sts/v1.0/issueToken');
  assert.equal(regional.ttsUrl, 'https://uaenorth.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(regional.customSpeechEndpoint, null);
  assert.equal(regional.defaultVoice, 'en-US-JennyNeural');

  const custom = getSpeechConfig({
    AZURE_SPEECH_KEY: 'secret-key-val',
    AZURE_SPEECH_REGION: 'eastus',
    AZURE_SPEECH_ENDPOINT: 'https://my-speech-res.cognitiveservices.azure.com/'
  });
  assert.equal(custom.stsUrl, 'https://my-speech-res.cognitiveservices.azure.com/sts/v1.0/issueToken');
  assert.equal(custom.ttsUrl, 'https://my-speech-res.cognitiveservices.azure.com/tts/cognitiveservices/v1');
  assert.equal(custom.customSpeechEndpoint, 'https://my-speech-res.cognitiveservices.azure.com');

  const urls = [];
  const logs = [];
  const provider = new AzureSpeechProvider({
    env: {
      AZURE_SPEECH_KEY: 'secret-key-val',
      AZURE_SPEECH_REGION: 'uaenorth',
      AZURE_SPEECH_ENDPOINT: 'https://uaenorth.api.cognitive.microsoft.com/',
      AZURE_SPEECH_VOICE: 'en-US-JennyNeural'
    },
    logger: { warn: msg => logs.push(msg) },
    fetchImpl: async url => {
      urls.push(String(url));
      if (String(url).includes('issueToken')) return new Response('ephemeral-tok', { status: 200 });
      return Response.json({ error: { code: '404', message: 'Resource not found secret-key-val' } }, { status: 404 });
    }
  });
  const tok = await provider.issueToken();
  assert.equal(tok.endpoint, null);
  await assert.rejects(provider.synthesizeSpeech({ text: 'Private candidate prompt' }), err => {
    assert.equal(err.code, 'SPEECH_UNAVAILABLE');
    assert.equal(err.upstreamStatus, 404);
    assert.equal(err.upstreamCode, '404');
    return true;
  });
  assert.equal(urls[1], 'https://uaenorth.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(logs.length, 1);
  const parsedLog = JSON.parse(logs[0]);
  assert.equal(parsedLog.httpStatus, 404);
  assert.equal(parsedLog.providerCode, '404');
  assert.doesNotMatch(logs[0], /secret-key-val|Private candidate prompt/);
});

test('VoiceSessionController handles state transitions, echo guard, duplicate events, interruptions and mic denial', async () => {
  const states = [];
  const captions = [];
  const transcripts = [];
  const errors = [];
  let recognizerInstance;

  const mockSdk = {
    CancellationReason: { Error: 1 },
    SpeechConfig: {
      fromAuthorizationToken: () => ({}),
      fromEndpoint: () => ({})
    },
    AudioConfig: {
      fromDefaultMicrophoneInput: () => ({}),
      fromMicrophoneInput: () => ({})
    },
    SpeechRecognizer: class {
      constructor() { recognizerInstance = this; }
      startContinuousRecognitionAsync(ok) { ok(); }
      stopContinuousRecognitionAsync(ok) { ok(); }
      close() {}
    }
  };

  const oldNav = globalThis.navigator;
  const oldAudio = globalThis.Audio;
  const oldUrl = globalThis.URL;
  let trackStopped = false;
  let audioPaused = false;
  let micDenied = false;

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          if (micDenied) throw Object.assign(new Error('Denied'), { name: 'NotAllowedError' });
          return { getTracks: () => [{ enabled: true, stop: () => { trackStopped = true; } }], getAudioTracks: () => [{ enabled: true }] };
        },
        enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in Mic' }]
      }
    }
  });
  globalThis.Audio = class {
    pause() { audioPaused = true; this.onended?.(); }
    play() {
      setTimeout(() => { if (!audioPaused) this.onended?.(); }, 40);
      return Promise.resolve();
    }
  };
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:mock-audio';
  URL.revokeObjectURL = () => {};

  try {
    let tokenCalls = 0;
    const ctrl = new VoiceSessionController({
      fetchToken: async () => ({ token: `tok-${++tokenCalls}`, region: 'eastus', locale: 'en-US', expiresInSeconds: 540 }),
      onState: s => states.push(s),
      onCaption: c => captions.push(c),
      onTranscript: t => transcripts.push(t),
      onError: e => errors.push(e),
      loadSdk: async () => mockSdk
    });

    assert.equal(await ctrl.connect(), true);
    assert.equal(ctrl.state, 'listening');

    // Duplicate recognized resultId is ignored
    recognizerInstance.recognizing(null, { result: { text: 'Using a hash' } });
    recognizerInstance.recognized(null, { result: { resultId: 'r1', text: 'Using a hash map.' } });
    recognizerInstance.recognized(null, { result: { resultId: 'r1', text: 'Using a hash map.' } });
    assert.deepEqual(transcripts, ['Using a hash map.']);
    assert.equal(captions[0], 'Using a hash');

    // Echo guard: while TTS is speaking, self-transcription is blocked
    const playPromise = ctrl.playAudioBlob(async () => ({ blob: new Blob(['mp3'], { type: 'audio/mpeg' }) }));
    assert.equal(ctrl.state, 'speaking');
    recognizerInstance.recognized(null, { result: { resultId: 'echo', text: 'Interviewer voice echo' } });
    assert.deepEqual(transcripts, ['Using a hash map.']);
    await new Promise(r => setTimeout(r, 15));

    // Interrupt active playback & mute/unmute
    ctrl.cancelPlayback({ resumeListening: true });
    await playPromise;
    assert.equal(audioPaused, true);
    assert.equal(ctrl.state, 'listening');
    await ctrl.setMuted(true);
    assert.equal(ctrl.state, 'paused');

    // Reconnect on transient recognition error
    await ctrl.setMuted(false);
    recognizerInstance.canceled(null, { reason: 1 });
    await new Promise(r => setTimeout(r, 15));
    assert.ok(tokenCalls >= 2);

    ctrl.dispose('completed');
    assert.equal(ctrl.state, 'completed');
    assert.equal(trackStopped, true);
    assert.ok(states.includes('connecting') && states.includes('listening') && states.includes('speaking') && states.includes('paused') && states.includes('completed'));

    // Mic denial degrades cleanly
    micDenied = true;
    const deniedCtrl = new VoiceSessionController({
      fetchToken: async () => ({ token: 'x', region: 'eastus' }),
      onState: () => {},
      onError: e => errors.push(e),
      loadSdk: async () => mockSdk
    });
    assert.equal(await deniedCtrl.connect(), false);
    assert.match(errors.at(-1), /Microphone permission was denied/);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: oldNav });
    globalThis.Audio = oldAudio;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    void oldUrl;
  }
});

test('speech HTTP endpoints: auth, entitlements, token issuance, TTS cache, quota bounds & error fallback', {
  skip: spawnSync('mongod', ['--version']).error?.code === 'ENOENT' && 'mongod not installed'
}, async t => {
  clearSpeechCaches();
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-speech-'));
  const mongo = spawn('mongod', ['--dbpath', dir, '--bind_ip', '127.0.0.1', '--port', '0', '--nounixsocket', '--replSet', 'speechTest'], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const stopped = once(mongo, 'close');
  const oldEnv = {
    MONGODB_URI: process.env.MONGODB_URI,
    AZURE_SPEECH_KEY: process.env.AZURE_SPEECH_KEY,
    AZURE_SPEECH_REGION: process.env.AZURE_SPEECH_REGION,
    AZURE_SPEECH_ENDPOINT: process.env.AZURE_SPEECH_ENDPOINT,
    AZURE_SPEECH_VOICE: process.env.AZURE_SPEECH_VOICE,
    AZURE_SPEECH_PRO_QUOTA: process.env.AZURE_SPEECH_PRO_QUOTA
  };
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    mongo.kill();
    await stopped;
    for (const [k, v] of Object.entries(oldEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const lines = createInterface({ input: mongo.stdout });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out starting isolated MongoDB')), 15000);
    lines.on('line', line => {
      if (!line.includes('Waiting for connections')) return;
      clearTimeout(timer);
      resolve(JSON.parse(line).attr.port);
    });
    stopped.then(() => { clearTimeout(timer); reject(new Error('Isolated MongoDB stopped')); });
  });
  const uri = `mongodb://127.0.0.1:${port}`;
  const bootstrap = new mongoose.mongo.MongoClient(`${uri}/?directConnection=true`);
  try {
    await bootstrap.db('admin').command({ replSetInitiate: { _id: 'speechTest', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  } finally { await bootstrap.close(); }
  process.env.MONGODB_URI = `${uri}/?replicaSet=speechTest`;
  process.env.AZURE_SPEECH_KEY = 'isolated-speech-secret';
  process.env.AZURE_SPEECH_REGION = 'eastus';
  delete process.env.AZURE_SPEECH_ENDPOINT;
  delete process.env.AZURE_SPEECH_VOICE;
  process.env.AZURE_SPEECH_PRO_QUOTA = '2';
  await connectStore();

  const app = express();
  app.use(express.json(), extractSession);
  app.use('/api', createApiRouter());
  app.use(centralizedErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  for (const [id, tier, status] of [['prouser', 'pro', 'active'], ['otherpro', 'pro_max', 'active'], ['freeuser', 'free', 'inactive']]) {
    await AccountModel.create({ _id: id, email: `${id}@example.invalid`, emailVerified: true });
    await saasStore.upsertUserSubscription(id, { tier, status });
  }

  const realFetch = globalThis.fetch;
  let speechDown = false;
  let azureCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    if (!target.includes('speech.microsoft.com') && !target.includes('api.cognitive.microsoft.com')) {
      return realFetch(url, init);
    }
    azureCalls += 1;
    if (speechDown) return new Response('unavailable', { status: 503 });
    if (target.includes('issueToken')) return new Response('short-lived-sts-jwt', { status: 200 });
    return new Response(Uint8Array.from([73, 68, 51, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  });

  async function req(id, method, route, body, key) {
    const headers = { 'Content-Type': 'application/json' };
    if (id) headers.Authorization = `Bearer ${jwt.sign({ sub: id }, secret)}`;
    if (key) headers['Idempotency-Key'] = key;
    const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/interviews${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    const ct = response.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await response.json() : await response.arrayBuffer();
    return { status: response.status, headers: response.headers, data };
  }

  // Create coding session (0 AI quota used) so we have a valid in-progress turn
  const start = await req('prouser', 'POST', '/adaptive', {
    role: 'backend-developer', topics: ['algorithms'], experienceLevel: 'beginner', difficulty: 'easy', durationMinutes: 5, includeCoding: true
  }, randomUUID());
  assert.equal(start.status, 201);
  const sid = start.data.session.id;
  const qid = start.data.session.question.id;

  // Status never exposes secret key
  const statusRes = await req('prouser', 'GET', '/speech/status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.data.configured, true);
  assert.doesNotMatch(JSON.stringify(statusRes.data), /isolated-speech-secret/);

  // Free user, unauthenticated user, and non-owner blocked
  assert.equal((await req(null, 'GET', '/speech/status')).status, 401);
  assert.equal((await req('freeuser', 'POST', '/speech/preview', { voiceId: 'en-US-GuyNeural' })).status, 403);
  assert.equal((await req('otherpro', 'POST', `/${sid}/speech/token`, {})).status, 404);
  assert.equal((await req('otherpro', 'POST', `/${sid}/speech/tts`, { questionId: qid, voiceId: 'en-US-GuyNeural' })).status, 404);

  // Provider failure rolls back speech quota
  speechDown = true;
  assert.equal((await req('prouser', 'POST', `/${sid}/speech/token`, {})).status, 503);
  let speechUsage = await saasModels.AiUsage.findOne({ accountId: 'prouser', assistantType: 'speech' }).lean();
  assert.equal(speechUsage.usedCount, 0);
  assert.equal(speechUsage.reservedCount, 0);
  speechDown = false;

  // Idempotent token issuance uses 1 quota slot across duplicate requests
  const tokenKey = randomUUID();
  const tok1 = await req('prouser', 'POST', `/${sid}/speech/token`, {}, tokenKey);
  const tok2 = await req('prouser', 'POST', `/${sid}/speech/token`, {}, tokenKey);
  assert.equal(tok1.status, 200);
  assert.equal(tok1.data.token, 'short-lived-sts-jwt');
  assert.equal(tok2.data.deduplicated, true);
  assert.doesNotMatch(JSON.stringify(tok1.data), /isolated-speech-secret/);
  assert.equal(azureCalls, 2); // 1 failed + 1 live token

  // Turn TTS synthesizes spoken coding prompt and caches replay without extra charge
  const tts1 = await req('prouser', 'POST', `/${sid}/speech/tts`, { questionId: qid, voiceId: 'en-US-AndrewMultilingualNeural' });
  const tts2 = await req('prouser', 'POST', `/${sid}/speech/tts`, { questionId: qid, voiceId: 'en-US-AndrewMultilingualNeural' });
  assert.equal(tts1.status, 200);
  assert.equal(tts1.headers.get('x-speech-cache'), 'miss');
  assert.equal(tts2.status, 200);
  assert.equal(tts2.headers.get('x-speech-cache'), 'hit');
  assert.equal(azureCalls, 3);

  // Bounded speech quota (limit = 2) rejects 3rd uncached speech operation with 429
  const previewExhausted = await req('prouser', 'POST', '/speech/preview', { voiceId: 'en-US-AvaMultilingualNeural' });
  assert.equal(previewExhausted.status, 429);
  assert.equal(previewExhausted.data.code, 'SPEECH_QUOTA_EXHAUSTED');
});

if (process.env.CODELENS_LIVE_SPEECH === '1') {
  test('live Azure Speech verification: token issuance & neural TTS latency', async () => {
    const provider = new AzureSpeechProvider();
    const tok = await provider.issueToken();
    assert.ok(tok.token && tok.token.length > 20);
    assert.equal(tok.endpoint, null);
    const tts = await provider.synthesizeSpeech({ text: 'How would you optimize this algorithm?' });
    assert.ok(tts.audioBuffer.length > 500);
    console.log(`Live Azure Speech verified (${tok.region}, ${tts.voiceId}): token ${tok.latencyMs}ms, TTS ${tts.latencyMs}ms (${tts.audioBuffer.length} bytes).`);
  });
}

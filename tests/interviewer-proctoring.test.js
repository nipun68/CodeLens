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
import { InterviewSession } from '../server/models/interviewModels.js';
import { AIService } from '../server/services/aiService.js';
import { validateStartProctoring } from '../server/services/interviewProctoringService.js';
import { ProctoringController } from '../client/src/utils/interviewProctoring.js';

function createFakeTrack() {
  return {
    kind: 'video',
    enabled: true,
    readyState: 'live',
    stopped: false,
    onended: null,
    stop() {
      this.stopped = true;
      this.readyState = 'ended';
    }
  };
}

test('validateStartProctoring enforces consent, rejects denied camera + enabled, and blocks extra fields', () => {
  assert.equal(validateStartProctoring(undefined), null);
  assert.throws(() => validateStartProctoring({ enabled: true, consentAccepted: false }), { status: 400 });
  assert.throws(() => validateStartProctoring({ enabled: true, consentAccepted: true, frameData: 'x' }), { status: 400 });
  assert.throws(() => validateStartProctoring({
    enabled: true,
    consentAccepted: true,
    readiness: { cameraPermission: 'denied' }
  }), { status: 400 });

  const unproctoredFallback = validateStartProctoring({
    enabled: false,
    consentAccepted: false,
    mode: 'unproctored',
    readiness: { cameraPermission: 'denied', micPermission: 'granted', faceCheckPassed: false, lightingStatus: 'unknown' }
  });
  assert.equal(unproctoredFallback.enabled, false);
  assert.equal(unproctoredFallback.mode, 'unproctored');
  assert.equal(unproctoredFallback.readiness.cameraPermission, 'denied');

  const proctored = validateStartProctoring({
    enabled: true,
    consentAccepted: true,
    readiness: { cameraPermission: 'granted', micPermission: 'granted', faceCheckPassed: true, lightingStatus: 'good' }
  });
  assert.equal(proctored.enabled, true);
  assert.equal(proctored.mode, 'proctored_practice');
});

test('ProctoringController handles StrictMode async disposal, model failures, camera drops, cooldowns, and signals', async () => {
  // 1. Permission denied -> degraded cleanly
  const states = [];
  const warnings = [];
  const deniedCtrl = new ProctoringController({
    config: { sampleIntervalMs: 60000, flushIntervalMs: 60000 },
    mediaDevices: { getUserMedia: async () => { throw Object.assign(new Error('Denied'), { name: 'NotAllowedError' }); } },
    onState: s => states.push(s),
    onWarning: w => warnings.push(w)
  });
  assert.equal(await deniedCtrl.start(), false);
  assert.equal(deniedCtrl.state, 'degraded');
  assert.ok(states.includes('initializing') && states.includes('degraded'));
  assert.equal(deniedCtrl.pendingEvents[0].type, 'camera_disconnected');
  await deniedCtrl.dispose();
  assert.equal(deniedCtrl.state, 'stopped');

  // 2. StrictMode race: dispose() called while getUserMedia / detector init is in flight stops late tracks & closes late detector
  let resolveMedia;
  const lateTrack = createFakeTrack();
  let detectorClosed = false;
  const strictCtrl = new ProctoringController({
    config: { sampleIntervalMs: 60000, flushIntervalMs: 60000 },
    mediaDevices: { getUserMedia: () => new Promise(r => { resolveMedia = r; }) },
    loadVision: async () => ({
      createMockDetector: () => ({
        detectForVideo: () => ({ detections: [{ categories: [{ score: 0.9 }] }] }),
        close: () => { detectorClosed = true; }
      })
    })
  });
  const startPromise = strictCtrl.start();
  await strictCtrl.dispose();
  resolveMedia({ getTracks: () => [lateTrack], getVideoTracks: () => [lateTrack] });
  assert.equal(await startPromise, false);
  assert.equal(lateTrack.stopped, true);
  assert.equal(detectorClosed, false);

  // 3. Model failure -> degraded without aborting stream cleanup
  const track3 = createFakeTrack();
  const modelFailCtrl = new ProctoringController({
    config: { sampleIntervalMs: 60000, flushIntervalMs: 60000 },
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track3], getVideoTracks: () => [track3] }) },
    loadVision: async () => { throw new Error('WASM load error'); }
  });
  assert.equal(await modelFailCtrl.start(), false);
  assert.equal(modelFailCtrl.state, 'degraded');
  assert.equal(modelFailCtrl.pendingEvents[0].type, 'model_unavailable');
  await modelFailCtrl.dispose();
  assert.equal(track3.stopped, true);

  // 4. Active CV sampling: single face -> absent (>= threshold) -> multiple faces + cooldown + paste + track disconnect
  const track4 = createFakeTrack();
  let detections = [{ categories: [{ score: 0.95 }] }];
  let closed = false;
  const flushed = [];
  const activeCtrl = new ProctoringController({
    config: {
      sampleIntervalMs: 60000,
      flushIntervalMs: 60000,
      faceAbsentThresholdMs: 1000,
      multipleFacesThresholdMs: 1000,
      eventCooldownMs: 15000
    },
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track4], getVideoTracks: () => [track4] }) },
    loadVision: async () => ({
      createMockDetector: () => ({
        detectForVideo: () => ({ detections }),
        close: () => { closed = true; }
      })
    }),
    getQuestionId: () => '507f1f77bcf86cd799439011',
    onFlush: async (payload, key) => { flushed.push({ payload, key }); }
  });
  activeCtrl.attachVideoElement({ readyState: 2, videoWidth: 640, videoHeight: 480, play: async () => {} });
  assert.equal(await activeCtrl.start(), true);
  assert.equal(activeCtrl.state, 'active');

  // Absence exceeds threshold -> emits once, respects cooldown
  detections = [];
  activeCtrl.sampleFrame(1000);
  activeCtrl.sampleFrame(2500);
  activeCtrl.sampleFrame(3500);
  assert.equal(activeCtrl.pendingEvents.filter(e => e.type === 'face_absent').length, 1);

  // Multiple faces exceeds threshold
  detections = [{ categories: [{ score: 0.9 }] }, { categories: [{ score: 0.85 }] }];
  activeCtrl.sampleFrame(4000);
  activeCtrl.sampleFrame(5200);
  assert.equal(activeCtrl.pendingEvents.filter(e => e.type === 'multiple_faces').length, 1);

  // Paste event (without reading clipboard) and duplicate cooldown
  activeCtrl.recordEditorPaste('507f1f77bcf86cd799439011');
  activeCtrl.recordEditorPaste('507f1f77bcf86cd799439011');
  assert.equal(activeCtrl.pendingEvents.filter(e => e.type === 'editor_paste').length, 1);

  // Flush and cleanup on unmount
  await activeCtrl.stopAndFlush();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].payload.events.length, 3);
  assert.match(flushed[0].key, /^[0-9a-f-]{36}$/i);
  assert.equal(closed, true);
  assert.equal(track4.stopped, true);
});

test('proctoring API, MongoDB persistence, idempotency, security boundaries, expiry & non-punitive report', {
  timeout: 25000,
  skip: spawnSync('mongod', ['--version']).error?.code === 'ENOENT' && 'mongod not installed'
}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codelens-proctor-'));
  const mongo = spawn('mongod', ['--dbpath', dir, '--bind_ip', '127.0.0.1', '--port', '0', '--nounixsocket', '--replSet', 'proctorTest'], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const stopped = once(mongo, 'close');
  const oldUri = process.env.MONGODB_URI;
  let server;
  t.after(async () => {
    server?.closeAllConnections?.();
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    mongo.kill();
    await stopped;
    if (oldUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = oldUri;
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
  lines.close();
  mongo.stdout.resume();

  const uri = `mongodb://127.0.0.1:${port}`;
  const bootstrap = new mongoose.mongo.MongoClient(`${uri}/?directConnection=true`);
  try {
    await bootstrap.db('admin').command({ replSetInitiate: { _id: 'proctorTest', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  } finally {
    await bootstrap.close();
  }

  process.env.MONGODB_URI = `${uri}/?replicaSet=proctorTest`;
  await connectStore();

  for (const [id, tier, status] of [
    ['proctorowner', 'pro', 'active'],
    ['proctorother', 'pro', 'active'],
    ['proctorfree', 'free', 'inactive']
  ]) {
    await AccountModel.create({ _id: id, email: `${id}@example.invalid`, emailVerified: true });
    await saasStore.upsertUserSubscription(id, { tier, status });
  }

  t.mock.method(AIService.prototype, 'generateResponse', async ({ responseFormat }) => {
    const schemaName = responseFormat?.json_schema?.name;
    if (schemaName === 'question') {
      return {
        content: JSON.stringify({ question: 'How would you design an in-memory LRU cache with constant-time lookups?' }),
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, latencyMs: 10 }
      };
    }
    return {
      content: JSON.stringify({
        correctness: 4, depth: 3, reasoning: 4, clarity: 4,
        strength: 'Clear hash map + doubly linked list design.',
        weakness: 'Could mention concurrency locking.',
        correction: '',
        recommendation: 'Practise lock striping.',
        probe: 'tradeoff'
      }),
      usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150, latencyMs: 12 }
    };
  });

  const app = express();
  app.use(express.json(), extractSession);
  app.use('/api', createApiRouter());
  app.use(centralizedErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/interviews`;

  async function req(user, method, suffix = '', body, headers = {}) {
    const token = jwt.sign({ sub: user }, secret, { expiresIn: '1h' });
    const res = await fetch(`${baseUrl}${suffix}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) })
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  }

  // 1. Start without consent -> rejected 400
  const missingConsent = await req('proctorowner', 'POST', '/adaptive', {
    role: 'backend-developer', experienceLevel: 'intermediate', difficulty: 'medium', topics: ['algorithms'], durationMinutes: 10,
    proctoring: { enabled: true, consentAccepted: false }
  }, { 'Idempotency-Key': randomUUID() });
  assert.equal(missingConsent.status, 400);

  // 2. Start proctored adaptive session with explicit consent
  const startKey = randomUUID();
  const started = await req('proctorowner', 'POST', '/adaptive', {
    role: 'backend-developer', experienceLevel: 'intermediate', difficulty: 'medium', topics: ['algorithms'], durationMinutes: 10,
    proctoring: {
      enabled: true,
      consentAccepted: true,
      mode: 'proctored_practice',
      readiness: { cameraPermission: 'granted', micPermission: 'granted', faceCheckPassed: true, lightingStatus: 'good' }
    }
  }, { 'Idempotency-Key': startKey });
  assert.equal(started.status, 201);
  const sid = started.data.session.id;
  assert.equal(started.data.session.proctoring.enabled, true);

  // 3. Cross-user access, free user & invalid frame/clipboard payload rejected
  assert.equal((await req('proctorother', 'POST', `/${sid}/proctoring/events`, { events: [] })).status, 404);
  assert.equal((await req('proctorfree', 'POST', `/${sid}/proctoring/events`, { events: [] })).status, 403);
  assert.equal((await req('proctorowner', 'POST', `/${sid}/proctoring/events`, {
    events: [{ clientEventId: 'evt-valid-001', type: 'face_absent', occurredAt: new Date().toISOString() }],
    webcamFrame: 'data:image/png;base64,AAAA'
  })).status, 400);
  assert.equal((await req('proctorowner', 'POST', `/${sid}/proctoring/events`, {
    events: [{ clientEventId: 'evt-valid-002', type: 'cheating_verdict', occurredAt: new Date().toISOString() }]
  })).status, 400);

  // 4. Record monitoring events + idempotent replay (zero duplicate counting)
  const batchKey = randomUUID();
  const batchBody = {
    detectorStatus: 'active',
    coverage: { activeDeltaMs: 12000, degradedDeltaMs: 0 },
    events: [
      { clientEventId: 'evt-absent-1001', type: 'face_absent', occurredAt: new Date().toISOString(), durationMs: 5500 },
      { clientEventId: 'evt-tab-1002', type: 'tab_hidden', occurredAt: new Date().toISOString(), durationMs: 2200 },
      { clientEventId: 'evt-paste-1003', type: 'editor_paste', occurredAt: new Date().toISOString() }
    ]
  };
  const firstPost = await req('proctorowner', 'POST', `/${sid}/proctoring/events`, batchBody, { 'Idempotency-Key': batchKey });
  const replayPost = await req('proctorowner', 'POST', `/${sid}/proctoring/events`, batchBody, { 'Idempotency-Key': batchKey });
  assert.equal(firstPost.status, 200);
  assert.equal(replayPost.status, 200);
  assert.equal(replayPost.data.proctoring.eventCounts.face_absent, 1);
  assert.equal(replayPost.data.proctoring.eventCounts.tab_hidden, 1);
  assert.equal(replayPost.data.proctoring.eventCounts.editor_paste, 1);
  // Clamped to actual elapsed session window (~2s) rather than trusting client-claimed 12000ms, and unchanged on replay.
  assert.ok(firstPost.data.proctoring.activeMs > 0 && firstPost.data.proctoring.activeMs <= 4000);
  assert.equal(replayPost.data.proctoring.activeMs, firstPost.data.proctoring.activeMs);

  // 5. Answer question and force expiry -> reject events after deadline -> complete -> verify monitoringSummary is separate & non-punitive
  const qid = started.data.session.question.id;
  const answered = await req('proctorowner', 'PUT', `/${sid}/answers`, {
    questionId: qid,
    answer: 'Use a doubly linked list and hash map for O(1) lookup and eviction.'
  });
  assert.equal(answered.status, 200);

  await InterviewSession.updateOne({ _id: sid }, { $set: { deadline: new Date(Date.now() - 1000) } });
  const expiredPost = await req('proctorowner', 'POST', `/${sid}/proctoring/events`, {
    events: [{ clientEventId: 'evt-late-1004', type: 'window_blur', occurredAt: new Date().toISOString() }]
  });
  assert.equal(expiredPost.status, 409);

  const completed = await req('proctorowner', 'POST', `/${sid}/complete`, {});
  assert.equal(completed.status, 200);
  const report = completed.data.session.report;
  // Technical score reflects pure answer rubric (avg of 4,3,4,4 * 25 = 94), zero penalty for monitoring events!
  assert.equal(report.score, 94);
  assert.equal(report.completionReason, 'time_expired');
  assert.match(report.scoreBreakdown, /rubric/i);
  assert.equal(report.questionFeedback.length, 1);
  assert.equal(report.questionFeedback[0].answered, true);
  assert.equal(report.questionFeedback[0].score, 94);
  assert.ok(report.learningResources.some(r => r.hash === 'algorithms'));
  assert.equal(report.monitoringSummary.enabled, true);
  assert.equal(report.monitoringSummary.mode, 'proctored_practice');
  assert.equal(report.monitoringSummary.coveragePercent, 100);
  assert.equal(report.monitoringSummary.interruptions, 1);
  assert.equal(report.monitoringSummary.eventCounts.face_absent, 1);
  assert.match(report.monitoringSummary.disclaimer, /never reduce technical marks/i);
  assert.ok(report.monitoringSummary.recommendations.length >= 2);
});

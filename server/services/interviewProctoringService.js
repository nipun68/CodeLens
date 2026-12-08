import mongoose from 'mongoose';
import { InterviewSession } from '../models/interviewModels.js';

export const PROCTORING_POLICY_VERSION = '2026-phase4-v1';
export const PROCTORING_MAX_BATCH = 25;
export const PROCTORING_MAX_STORED_EVENTS = 100;
export const PROCTORING_MAX_EVENT_IDS = 300;
export const PROCTORING_MAX_DELTA_MS = 120000;

export const EVENT_META = Object.freeze({
  face_absent: { source: 'vision', severity: 'warning' },
  multiple_faces: { source: 'vision', severity: 'warning' },
  camera_low_light: { source: 'vision', severity: 'notice' },
  camera_disconnected: { source: 'vision', severity: 'warning' },
  model_unavailable: { source: 'system', severity: 'info' },
  tab_hidden: { source: 'browser', severity: 'warning' },
  window_blur: { source: 'browser', severity: 'notice' },
  fullscreen_exit: { source: 'browser', severity: 'notice' },
  editor_paste: { source: 'browser', severity: 'notice' }
});

export const PROCTORING_EVENT_TYPES = Object.freeze(Object.keys(EVENT_META));
export const PROCTORING_STATES = Object.freeze(['disabled', 'initializing', 'active', 'degraded', 'stopped', 'error']);
const PERMISSION_VALUES = new Set(['granted', 'denied', 'unavailable', 'skipped']);
const LIGHTING_VALUES = new Set(['good', 'low_light', 'unknown']);
const DEGRADED_REASONS = new Set(['camera_denied', 'camera_disconnected', 'low_light', 'model_unavailable', 'camera_error', 'paused']);
const INTERRUPTION_TYPES = new Set(['camera_disconnected', 'model_unavailable', 'tab_hidden', 'window_blur', 'fullscreen_exit']);

const fail = (status, message, code) => Object.assign(new Error(message), { status, code, expose: true });
const checkPlain = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(400, `Invalid ${label}.`);
};
const checkKeys = (obj, allowed, label) => {
  checkPlain(obj, label);
  if (Object.keys(obj).some(k => !allowed.includes(k))) throw fail(400, `Unsupported field in ${label}.`);
};
const readMapObj = value => {
  if (!value) return {};
  if (value instanceof Map) return Object.fromEntries(value.entries());
  return { ...value };
};

export function validateStartProctoring(raw) {
  if (raw === undefined || raw === null) return null;
  checkKeys(raw, ['enabled', 'consentAccepted', 'mode', 'readiness'], 'proctoring configuration');
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    throw fail(400, 'proctoring.enabled must be a boolean.');
  }
  const enabled = Boolean(raw.enabled);
  if (raw.consentAccepted !== undefined && typeof raw.consentAccepted !== 'boolean') {
    throw fail(400, 'proctoring.consentAccepted must be a boolean.');
  }
  if (enabled && raw.consentAccepted !== true) {
    throw fail(400, 'Explicit consent is required before enabling proctored practice mode.');
  }
  if (raw.mode !== undefined && !['proctored_practice', 'unproctored'].includes(raw.mode)) {
    throw fail(400, 'Invalid proctoring mode.');
  }
  const readiness = {
    cameraPermission: 'skipped',
    micPermission: 'skipped',
    faceCheckPassed: false,
    lightingStatus: 'unknown'
  };
  if (raw.readiness !== undefined) {
    checkKeys(raw.readiness, ['cameraPermission', 'micPermission', 'faceCheckPassed', 'lightingStatus'], 'proctoring readiness');
    if (raw.readiness.cameraPermission !== undefined) {
      if (!PERMISSION_VALUES.has(raw.readiness.cameraPermission)) throw fail(400, 'Invalid cameraPermission.');
      readiness.cameraPermission = raw.readiness.cameraPermission;
    }
    if (raw.readiness.micPermission !== undefined) {
      if (!PERMISSION_VALUES.has(raw.readiness.micPermission)) throw fail(400, 'Invalid micPermission.');
      readiness.micPermission = raw.readiness.micPermission;
    }
    if (raw.readiness.faceCheckPassed !== undefined) {
      if (typeof raw.readiness.faceCheckPassed !== 'boolean') throw fail(400, 'faceCheckPassed must be a boolean.');
      readiness.faceCheckPassed = raw.readiness.faceCheckPassed;
    }
    if (raw.readiness.lightingStatus !== undefined) {
      if (!LIGHTING_VALUES.has(raw.readiness.lightingStatus)) throw fail(400, 'Invalid lightingStatus.');
      readiness.lightingStatus = raw.readiness.lightingStatus;
    }
  }
  if (enabled && readiness.cameraPermission === 'denied') {
    throw fail(400, 'Camera permission was denied; start in unproctored practice mode instead.');
  }
  return {
    enabled,
    consentAccepted: Boolean(raw.consentAccepted),
    ...(enabled && { consentAt: new Date() }),
    policyVersion: PROCTORING_POLICY_VERSION,
    mode: enabled ? 'proctored_practice' : 'unproctored',
    readiness,
    coverage: {
      activeMs: 0,
      degradedMs: 0,
      degradedReasons: [],
      detectorStatus: enabled ? 'initializing' : 'disabled'
    },
    eventCounts: {},
    events: [],
    receivedEventIds: []
  };
}

export function publicProctoringSummary(proctoring) {
  if (!proctoring) return undefined;
  const counts = readMapObj(proctoring.eventCounts);
  const activeMs = Number(proctoring.coverage?.activeMs || 0);
  const degradedMs = Number(proctoring.coverage?.degradedMs || 0);
  const totalMonitoredMs = activeMs + degradedMs;
  const coveragePercent = totalMonitoredMs > 0 ? Math.round((100 * activeMs) / totalMonitoredMs) : 0;
  return {
    enabled: Boolean(proctoring.enabled),
    mode: proctoring.mode || (proctoring.enabled ? 'proctored_practice' : 'unproctored'),
    policyVersion: proctoring.policyVersion || PROCTORING_POLICY_VERSION,
    readiness: proctoring.readiness || null,
    detectorStatus: proctoring.coverage?.detectorStatus || (proctoring.enabled ? 'initializing' : 'disabled'),
    activeMs,
    degradedMs,
    totalMonitoredMs,
    coveragePercent,
    degradedReasons: [...(proctoring.coverage?.degradedReasons || [])],
    eventCounts: counts,
    recentEvents: (proctoring.events || []).slice(-12).map(({ clientEventId: _id, ...ev }) => ev)
  };
}

function validateEventsInput(rawEvents, sessionCreatedAt) {
  if (rawEvents === undefined) return [];
  if (!Array.isArray(rawEvents) || rawEvents.length > PROCTORING_MAX_BATCH) {
    throw fail(400, `events must contain at most ${PROCTORING_MAX_BATCH} items.`);
  }
  const minTime = new Date(sessionCreatedAt).getTime() - 10000;
  const maxTime = Date.now() + 10000;
  return rawEvents.map(item => {
    checkKeys(item, ['clientEventId', 'type', 'occurredAt', 'durationMs', 'questionId'], 'proctoring event');
    if (typeof item.clientEventId !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(item.clientEventId)) {
      throw fail(400, 'Invalid clientEventId format.');
    }
    const meta = EVENT_META[item.type];
    if (!meta) throw fail(400, `Unsupported proctoring event type: ${item.type}`);
    const occurredMs = Date.parse(item.occurredAt);
    if (!Number.isFinite(occurredMs) || occurredMs < minTime || occurredMs > maxTime) {
      throw fail(400, 'Proctoring event timestamp is outside the active session window.');
    }
    let durationMs;
    if (item.durationMs !== undefined) {
      if (!Number.isInteger(item.durationMs) || item.durationMs < 0 || item.durationMs > 7200000) {
        throw fail(400, 'Invalid event durationMs.');
      }
      durationMs = item.durationMs;
    }
    let questionId;
    if (item.questionId !== undefined && item.questionId !== null) {
      if (typeof item.questionId !== 'string' || !mongoose.isObjectIdOrHexString(item.questionId)) {
        throw fail(400, 'Invalid questionId on proctoring event.');
      }
      questionId = item.questionId.toLowerCase();
    }
    return {
      clientEventId: item.clientEventId,
      type: item.type,
      severity: meta.severity,
      occurredAt: new Date(occurredMs),
      ...(durationMs !== undefined && { durationMs }),
      source: meta.source,
      ...(questionId !== undefined && { questionId })
    };
  });
}

function validateCoverageInput(rawCoverage) {
  if (rawCoverage === undefined) return { activeDeltaMs: 0, degradedDeltaMs: 0, degradedReason: null };
  checkKeys(rawCoverage, ['activeDeltaMs', 'degradedDeltaMs', 'degradedReason'], 'coverage');
  const activeDeltaMs = rawCoverage.activeDeltaMs ?? 0;
  const degradedDeltaMs = rawCoverage.degradedDeltaMs ?? 0;
  if (!Number.isInteger(activeDeltaMs) || activeDeltaMs < 0 || activeDeltaMs > PROCTORING_MAX_DELTA_MS ||
      !Number.isInteger(degradedDeltaMs) || degradedDeltaMs < 0 || degradedDeltaMs > PROCTORING_MAX_DELTA_MS) {
    throw fail(400, 'Coverage deltas must be whole milliseconds within batch bounds.');
  }
  let degradedReason = null;
  if (rawCoverage.degradedReason !== undefined && rawCoverage.degradedReason !== null) {
    if (!DEGRADED_REASONS.has(rawCoverage.degradedReason)) throw fail(400, 'Invalid degradedReason.');
    degradedReason = rawCoverage.degradedReason;
  }
  return { activeDeltaMs, degradedDeltaMs, degradedReason };
}

export async function recordProctoringBatch({ sessionId, ownerFilter, body, requestKey }) {
  checkKeys(body ?? {}, ['events', 'coverage', 'detectorStatus'], 'proctoring telemetry batch');
  if (body?.detectorStatus !== undefined && !PROCTORING_STATES.includes(body.detectorStatus)) {
    throw fail(400, 'Invalid detectorStatus.');
  }
  if (requestKey && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestKey)) {
    throw fail(400, 'Idempotency-Key must be a UUID.');
  }
  const reqToken = requestKey ? `req:${requestKey.toLowerCase()}` : null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const now = new Date();
    const session = await InterviewSession.findOne(ownerFilter)
      .select('+proctoring.receivedEventIds')
      .lean();
    if (!session) throw fail(404, 'Interview session not found.');
    if (session.status !== 'in_progress' || new Date(session.deadline) <= now) {
      throw fail(409, 'Interview session is closed.', 'INTERVIEW_CLOSED');
    }
    if (!session.proctoring?.enabled) {
      throw fail(409, 'Proctoring is disabled for this interview session.', 'PROCTORING_DISABLED');
    }

    const parsedEvents = validateEventsInput(body?.events, session.createdAt);
    const coverage = validateCoverageInput(body?.coverage);
    const seen = new Set(session.proctoring.receivedEventIds || []);
    const batchDuplicate = Boolean(reqToken && seen.has(reqToken));

    const newEvents = [];
    for (const ev of parsedEvents) {
      if (!seen.has(ev.clientEventId)) {
        seen.add(ev.clientEventId);
        newEvents.push(ev);
      }
    }

    const newKeys = newEvents.map(e => e.clientEventId);
    if (reqToken && !batchDuplicate) newKeys.push(reqToken);

    if (!newEvents.length && batchDuplicate && !body?.detectorStatus) {
      return publicProctoringSummary(session.proctoring);
    }

    const maxElapsedMs = Math.min(
      Math.max(0, Date.now() - new Date(session.createdAt).getTime() + 2000),
      session.durationMinutes * 60000
    );
    const currentActive = Number(session.proctoring.coverage?.activeMs || 0);
    const currentDegraded = Number(session.proctoring.coverage?.degradedMs || 0);
    const remainingBudget = Math.max(0, maxElapsedMs - (currentActive + currentDegraded));
    const applyCoverage = !batchDuplicate;
    const addActive = applyCoverage ? Math.min(coverage.activeDeltaMs, remainingBudget) : 0;
    const addDegraded = applyCoverage ? Math.min(coverage.degradedDeltaMs, Math.max(0, remainingBudget - addActive)) : 0;

    const inc = {};
    if (addActive > 0) inc['proctoring.coverage.activeMs'] = addActive;
    if (addDegraded > 0) inc['proctoring.coverage.degradedMs'] = addDegraded;
    for (const ev of newEvents) {
      const key = `proctoring.eventCounts.${ev.type}`;
      inc[key] = (inc[key] || 0) + 1;
    }

    const set = { 'proctoring.coverage.lastHeartbeatAt': now };
    if (body?.detectorStatus) set['proctoring.coverage.detectorStatus'] = body.detectorStatus;

    const push = {};
    if (newEvents.length) {
      push['proctoring.events'] = { $each: newEvents, $slice: -PROCTORING_MAX_STORED_EVENTS };
    }
    if (newKeys.length) {
      push['proctoring.receivedEventIds'] = { $each: newKeys, $slice: -PROCTORING_MAX_EVENT_IDS };
    }

    const update = { $set: set };
    if (Object.keys(inc).length) update.$inc = inc;
    if (Object.keys(push).length) update.$push = push;
    if (coverage.degradedReason) update.$addToSet = { 'proctoring.coverage.degradedReasons': coverage.degradedReason };

    const updated = await InterviewSession.findOneAndUpdate({
      _id: sessionId,
      userId: session.userId,
      status: 'in_progress',
      deadline: { $gt: now },
      expiresAt: { $gt: now },
      'proctoring.enabled': true,
      ...(newKeys.length ? { 'proctoring.receivedEventIds': { $nin: newKeys } } : {})
    }, update, { new: true }).lean();

    if (updated) return publicProctoringSummary(updated.proctoring);
  }

  throw fail(409, 'Monitoring state updated concurrently; retry.', 'INTERVIEW_CONFLICT');
}

export function buildMonitoringSummary(session) {
  const proctoring = session?.proctoring;
  if (!proctoring?.enabled) return undefined;

  const counts = readMapObj(proctoring.eventCounts);
  const activeMs = Number(proctoring.coverage?.activeMs || 0);
  const degradedMs = Number(proctoring.coverage?.degradedMs || 0);
  const totalMonitoredMs = activeMs + degradedMs;
  const coveragePercent = totalMonitoredMs > 0 ? Math.round((100 * activeMs) / totalMonitoredMs) : 0;

  let interruptions = 0;
  for (const [type, count] of Object.entries(counts)) {
    if (INTERRUPTION_TYPES.has(type)) interruptions += Number(count || 0);
  }

  const recommendations = [];
  if ((counts.camera_low_light || 0) > 0 || proctoring.readiness?.lightingStatus === 'low_light') {
    recommendations.push('Use front-facing room lighting so local face presence detection stays reliable.');
  }
  if ((counts.face_absent || 0) > 0) {
    recommendations.push('Keep your camera centered at eye level to avoid prolonged absence alerts during deep thinking.');
  }
  if ((counts.multiple_faces || 0) > 0) {
    recommendations.push('Practise in a quiet room where only one person is visible in the webcam frame.');
  }
  if ((counts.tab_hidden || 0) + (counts.window_blur || 0) + (counts.fullscreen_exit || 0) > 0) {
    recommendations.push('Silence OS notifications and remain inside the interview window to reduce focus switches.');
  }
  if ((counts.editor_paste || 0) > 0) {
    recommendations.push('Practise writing helper code directly in the CodeLens editor to mirror whiteboard interviews.');
  }
  if ((counts.camera_disconnected || 0) + (counts.model_unavailable || 0) > 0) {
    recommendations.push('Check webcam connection and browser WebAssembly support before proctored sessions.');
  }
  if (!recommendations.length) {
    recommendations.push('Camera presence and browser focus remained steady throughout this practice session.');
  }

  return {
    enabled: true,
    mode: proctoring.mode || 'proctored_practice',
    disclaimer: 'Monitoring signals reflect client-side camera and browser observations during practice. Hardware drops, lighting, or system notifications can trigger notices; signals are never verified evidence and never reduce technical marks.',
    coveragePercent,
    activeMs,
    degradedMs,
    totalMonitoredMs,
    interruptions,
    degradedReasons: [...(proctoring.coverage?.degradedReasons || [])],
    eventCounts: counts,
    timeline: (proctoring.events || []).slice(-50).map(({ clientEventId: _id, ...ev }) => ev),
    recommendations: recommendations.slice(0, 6)
  };
}

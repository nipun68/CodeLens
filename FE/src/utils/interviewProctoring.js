export const PROCTORING_STATES = Object.freeze([
  'disabled',
  'initializing',
  'active',
  'degraded',
  'stopped',
  'error'
]);

const DEFAULT_MODEL_ASSET = typeof import.meta !== 'undefined' && import.meta.env?.VITE_PROCTORING_MODEL_URL
  ? import.meta.env.VITE_PROCTORING_MODEL_URL
  : '/mediapipe/blaze_face_short_range.tflite';

const DEFAULT_WASM_BASE = typeof import.meta !== 'undefined' && import.meta.env?.VITE_PROCTORING_WASM_PATH
  ? import.meta.env.VITE_PROCTORING_WASM_PATH
  : '/mediapipe/wasm';

export const DEFAULT_PROCTORING_CONFIG = Object.freeze({
  sampleIntervalMs: 1200,
  minDetectionConfidence: 0.55,
  faceAbsentThresholdMs: 5000,
  multipleFacesThresholdMs: 2500,
  tabHiddenThresholdMs: 1500,
  blurThresholdMs: 3500,
  lowLightThresholdLuma: 38,
  lowLightConsecutiveSamples: 3,
  eventCooldownMs: 15000,
  flushIntervalMs: 10000,
  wasmBasePath: DEFAULT_WASM_BASE,
  modelAssetPath: DEFAULT_MODEL_ASSET
});

function createUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function mapMediaPermissionError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return { status: 'denied', message: 'Camera permission was denied. You can still run unproctored practice.' };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return { status: 'unavailable', message: 'No working camera device was detected. Unproctored practice remains available.' };
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return { status: 'unavailable', message: 'Camera is busy in another app. Close the other app or practise unproctored.' };
  }
  return { status: 'unavailable', message: err?.message || 'Camera unavailable. You can still continue unproctored.' };
}

export async function defaultLoadVisionModule() {
  if (typeof window !== 'undefined' && window.__CODELENS_TEST_VISION__) {
    return window.__CODELENS_TEST_VISION__;
  }
  return import('@mediapipe/tasks-vision');
}

export async function createMediaPipeFaceDetector({ loadVision = defaultLoadVisionModule, runningMode = 'VIDEO', config = {} } = {}) {
  const cfg = { ...DEFAULT_PROCTORING_CONFIG, ...config };
  const vision = await loadVision();
  if (vision.createMockDetector) {
    return vision.createMockDetector({ runningMode, minDetectionConfidence: cfg.minDetectionConfidence });
  }
  const { FilesetResolver, FaceDetector } = vision;
  const fileset = await FilesetResolver.forVisionTasks(cfg.wasmBasePath);
  return FaceDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: cfg.modelAssetPath },
    runningMode,
    minDetectionConfidence: cfg.minDetectionConfidence
  });
}

export function estimateVideoLuma(videoEl, canvas) {
  if (!videoEl || !canvas || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return null;
  }
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    const pixels = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return pixels > 0 ? Math.round(sum / pixels) : null;
  } catch {
    return null;
  }
}

function validDetections(result, minConfidence) {
  const list = Array.isArray(result?.detections) ? result.detections : [];
  return list.filter(d => {
    const score = d?.categories?.[0]?.score;
    return score === undefined || score >= minConfidence;
  });
}

export async function runProctoringReadinessCheck({
  checkMic = true,
  config = {},
  loadVision = defaultLoadVisionModule,
  mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : null
} = {}) {
  const cfg = { ...DEFAULT_PROCTORING_CONFIG, ...config };
  if (!mediaDevices?.getUserMedia) {
    return {
      cameraPermission: 'unavailable',
      micPermission: checkMic ? 'unavailable' : 'skipped',
      faceCheckPassed: false,
      lightingStatus: 'unknown',
      faceCount: 0,
      modelReady: false,
      warning: 'Browser camera API is unavailable here. You can practise in unproctored mode.',
      stream: null,
      cleanup: () => {}
    };
  }

  let videoStream = null;
  let micStream = null;
  let detector = null;
  let cameraPermission = 'skipped';
  let micPermission = checkMic ? 'skipped' : 'skipped';
  let warning = '';

  const cleanup = () => {
    for (const s of [videoStream, micStream]) {
      if (s?.getTracks) s.getTracks().forEach(t => { try { t.stop(); } catch {} });
    }
    videoStream = null;
    micStream = null;
    try { detector?.close?.(); } catch {}
    detector = null;
  };

  try {
    videoStream = await mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false
    });
    cameraPermission = 'granted';
  } catch (err) {
    const mapped = mapMediaPermissionError(err);
    cameraPermission = mapped.status;
    warning = mapped.message;
  }

  if (checkMic) {
    try {
      micStream = await mediaDevices.getUserMedia({ audio: true, video: false });
      micPermission = 'granted';
    } catch (err) {
      micPermission = mapMediaPermissionError(err).status;
    } finally {
      if (micStream?.getTracks) micStream.getTracks().forEach(t => { try { t.stop(); } catch {} });
      micStream = null;
    }
  }

  if (cameraPermission !== 'granted' || !videoStream) {
    cleanup();
    return {
      cameraPermission,
      micPermission,
      faceCheckPassed: false,
      lightingStatus: 'unknown',
      faceCount: 0,
      modelReady: false,
      warning: warning || 'Camera unavailable. You can still start an unproctored practice session.',
      stream: null,
      cleanup: () => {}
    };
  }

  let modelReady = false;
  let faceCount = 0;
  let lightingStatus = 'unknown';
  let faceCheckPassed = false;

  try {
    detector = await createMediaPipeFaceDetector({ loadVision, runningMode: 'IMAGE', config: cfg });
    modelReady = true;
  } catch {
    warning = 'Local face detector failed to load. Camera preview works, and session can fall back gracefully.';
  }

  if (typeof document !== 'undefined' && videoStream) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = videoStream;
    try {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        video.onloadeddata = () => { clearTimeout(timer); resolve(); };
        video.play().catch(() => {});
      });
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 48;
      const luma = estimateVideoLuma(video, canvas);
      if (luma !== null) {
        lightingStatus = luma < cfg.lowLightThresholdLuma ? 'low_light' : 'good';
      }
      if (detector && video.readyState >= 2) {
        const res = detector.detect ? detector.detect(video) : detector.detectForVideo?.(video, performance.now());
        const faces = validDetections(res, cfg.minDetectionConfidence);
        faceCount = faces.length;
        faceCheckPassed = faceCount === 1;
        if (!warning) {
          if (faceCount === 0) warning = lightingStatus === 'low_light' ? 'Lighting looks dim. Brighten front lighting or sit closer.' : 'Center your face clearly inside the camera frame.';
          else if (faceCount > 1) warning = 'Multiple faces detected. Practise alone in view for cleanest signals.';
        }
      }
    } finally {
      try { video.pause(); video.srcObject = null; } catch {}
    }
  }

  try { detector?.close?.(); } catch {}
  detector = null;

  return {
    cameraPermission,
    micPermission,
    faceCheckPassed,
    lightingStatus,
    faceCount,
    modelReady,
    warning,
    stream: videoStream,
    cleanup
  };
}

export class ProctoringController {
  constructor({
    config = {},
    loadVision = defaultLoadVisionModule,
    mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : null,
    onState = () => {},
    onStatusDetail = () => {},
    onWarning = () => {},
    onFlush = async () => {},
    getQuestionId = () => null
  } = {}) {
    const runtimeOverrides = (typeof window !== 'undefined' && window.__CODELENS_TEST_PROCTOR_CONFIG__) || {};
    this.config = { ...DEFAULT_PROCTORING_CONFIG, ...runtimeOverrides, ...config };
    this.loadVision = loadVision;
    this.mediaDevices = mediaDevices;
    this.onState = onState;
    this.onStatusDetail = onStatusDetail;
    this.onWarning = onWarning;
    this.onFlush = onFlush;
    this.getQuestionId = getQuestionId;

    this.state = 'disabled';
    this.disposed = false;
    this.initToken = 0;
    this.stream = null;
    this.videoEl = null;
    this.detector = null;
    this.canvas = null;

    this.sampleTimer = null;
    this.flushTimer = null;
    this.blurTimer = null;
    this.tabTimer = null;

    this.cameraPaused = false;
    this.suspendedBrowserSignals = false;
    this.wasFullscreen = false;
    this.degradedReason = null;

    this.absentSince = null;
    this.multipleSince = null;
    this.darkSamples = 0;
    this.lastEventAt = new Map();
    this.pendingEvents = [];
    this.activeDeltaMs = 0;
    this.degradedDeltaMs = 0;
    this.lastTickAt = 0;
    this.lastSentStatus = null;
    this.inFlightFlush = null;
    this.boundListeners = null;
  }

  setState(next) {
    if (this.disposed && next !== 'stopped') return;
    this.state = next;
    this.onState(next);
  }

  attachVideoElement(videoEl) {
    this.videoEl = videoEl;
    if (videoEl && this.stream && videoEl.srcObject !== this.stream) {
      videoEl.srcObject = this.stream;
      videoEl.play?.().catch(() => {});
    }
  }

  setSuspendedBrowserSignals(suspended) {
    this.suspendedBrowserSignals = Boolean(suspended);
    if (this.suspendedBrowserSignals) {
      clearTimeout(this.blurTimer);
      this.blurTimer = null;
      clearTimeout(this.tabTimer);
      this.tabTimer = null;
    }
  }

  async setCameraPaused(paused) {
    if (this.disposed || this.state === 'disabled' || this.state === 'stopped') return;
    this.accumulateTick();
    this.cameraPaused = Boolean(paused);
    if (this.stream) {
      for (const track of this.stream.getVideoTracks()) {
        track.enabled = !this.cameraPaused;
      }
    }
    if (this.cameraPaused) {
      this.absentSince = null;
      this.multipleSince = null;
      this.degradedReason = 'paused';
      this.setState('degraded');
      this.onStatusDetail({ faceStatus: 'paused', lightingStatus: 'unknown', faceCount: 0 });
    } else if (this.detector && this.stream?.getVideoTracks().some(t => t.readyState === 'live')) {
      this.degradedReason = null;
      this.setState('active');
    }
  }

  accumulateTick() {
    if (!this.lastTickAt) {
      this.lastTickAt = Date.now();
      return;
    }
    const now = Date.now();
    const delta = Math.max(0, Math.min(30000, now - this.lastTickAt));
    this.lastTickAt = now;
    if (this.state === 'active') this.activeDeltaMs += delta;
    else if (this.state === 'degraded' || this.state === 'error') this.degradedDeltaMs += delta;
  }

  emitEvent(type, { durationMs, warningText, questionId = undefined, ignoreCooldown = false } = {}) {
    if (this.disposed) return false;
    const now = Date.now();
    const last = this.lastEventAt.get(type) || 0;
    if (!ignoreCooldown && now - last < this.config.eventCooldownMs) return false;
    this.lastEventAt.set(type, now);
    const resolvedQid = questionId !== undefined ? questionId : this.getQuestionId?.();
    const ev = {
      clientEventId: createUuid(),
      type,
      occurredAt: new Date(now).toISOString(),
      ...(Number.isInteger(durationMs) && durationMs >= 0 && { durationMs }),
      ...(resolvedQid && { questionId: resolvedQid })
    };
    this.pendingEvents.push(ev);
    if (this.pendingEvents.length > 50) this.pendingEvents.shift();
    if (warningText) this.onWarning({ type, message: warningText, occurredAt: ev.occurredAt });
    if (this.pendingEvents.length >= 5) void this.flush();
    return true;
  }

  recordEditorPaste(questionId) {
    if (this.disposed || (this.state !== 'active' && this.state !== 'degraded' && this.state !== 'initializing')) return;
    this.emitEvent('editor_paste', {
      questionId,
      warningText: 'Paste detected in the coding editor (clipboard content is never inspected).'
    });
  }

  installBrowserListeners() {
    if (typeof window === 'undefined' || typeof document === 'undefined' || this.boundListeners) return;

    this.wasFullscreen = Boolean(document.fullscreenElement);

    const onVisibility = () => {
      if (this.disposed || this.suspendedBrowserSignals) return;
      if (document.visibilityState === 'hidden') {
        clearTimeout(this.blurTimer);
        this.blurTimer = null;
        if (!this.tabTimer) {
          const startedAt = Date.now();
          this.tabTimer = setTimeout(() => {
            this.tabTimer = null;
            if (!this.disposed && !this.suspendedBrowserSignals && document.visibilityState === 'hidden') {
              this.emitEvent('tab_hidden', {
                durationMs: Date.now() - startedAt,
                warningText: 'Interview tab moved to background. Stay on this tab during practice.'
              });
            }
          }, this.config.tabHiddenThresholdMs);
        }
      } else {
        clearTimeout(this.tabTimer);
        this.tabTimer = null;
      }
    };

    const onBlur = () => {
      if (this.disposed || this.suspendedBrowserSignals || document.visibilityState === 'hidden') return;
      if (this.blurTimer) return;
      const startedAt = Date.now();
      this.blurTimer = setTimeout(() => {
        this.blurTimer = null;
        if (!this.disposed && !this.suspendedBrowserSignals && document.visibilityState !== 'hidden' && !document.hasFocus?.()) {
          this.emitEvent('window_blur', {
            durationMs: Date.now() - startedAt,
            warningText: 'Window lost focus briefly during practice.'
          });
        }
      }, this.config.blurThresholdMs);
    };

    const onFocus = () => {
      clearTimeout(this.blurTimer);
      this.blurTimer = null;
    };

    const onFullscreenChange = () => {
      if (this.disposed) return;
      const isFs = Boolean(document.fullscreenElement);
      if (this.wasFullscreen && !isFs && !this.suspendedBrowserSignals) {
        this.emitEvent('fullscreen_exit', {
          warningText: 'Fullscreen mode exited. Continue in fullscreen or normal view.'
        });
      }
      this.wasFullscreen = isFs;
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('fullscreenchange', onFullscreenChange);

    this.boundListeners = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }

  sampleFrame(now = Date.now()) {
    if (this.disposed || this.cameraPaused || !this.detector) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (!this.videoEl || (this.videoEl.readyState !== undefined && this.videoEl.readyState < 2)) return;

    const tracks = this.stream?.getVideoTracks?.() || [];
    if (tracks.length > 0 && tracks.every(t => t.readyState === 'ended')) {
      this.handleCameraDisconnect();
      return;
    }

    if (!this.canvas && typeof document !== 'undefined') {
      this.canvas = document.createElement('canvas');
      this.canvas.width = 64;
      this.canvas.height = 48;
    }
    const luma = estimateVideoLuma(this.videoEl, this.canvas);

    let result;
    try {
      result = this.detector.detectForVideo
        ? this.detector.detectForVideo(this.videoEl, Math.round(typeof performance !== 'undefined' ? performance.now() : now))
        : this.detector.detect?.(this.videoEl);
    } catch {
      return;
    }

    const faces = validDetections(result, this.config.minDetectionConfidence);
    const faceCount = faces.length;

    if (faceCount === 1) {
      this.absentSince = null;
      this.multipleSince = null;
      this.darkSamples = 0;
      this.onStatusDetail({ faceStatus: 'present', lightingStatus: 'good', faceCount: 1 });
      return;
    }

    if (faceCount > 1) {
      this.absentSince = null;
      this.darkSamples = 0;
      if (!this.multipleSince) this.multipleSince = now;
      const elapsed = now - this.multipleSince;
      this.onStatusDetail({ faceStatus: 'multiple', lightingStatus: luma !== null && luma < this.config.lowLightThresholdLuma ? 'low_light' : 'good', faceCount });
      if (elapsed >= this.config.multipleFacesThresholdMs) {
        this.emitEvent('multiple_faces', {
          durationMs: elapsed,
          warningText: 'Multiple faces detected in view. Keep only yourself on camera.'
        });
      }
      return;
    }

    // 0 faces detected
    this.multipleSince = null;
    if (luma !== null && luma < this.config.lowLightThresholdLuma) {
      this.darkSamples += 1;
      if (this.darkSamples >= this.config.lowLightConsecutiveSamples) {
        this.onStatusDetail({ faceStatus: 'low_light', lightingStatus: 'low_light', faceCount: 0 });
        this.emitEvent('camera_low_light', {
          warningText: 'Camera lighting is too dim for reliable face detection.'
        });
        return;
      }
    } else {
      this.darkSamples = 0;
    }

    if (!this.absentSince) this.absentSince = now;
    const elapsed = now - this.absentSince;
    this.onStatusDetail({ faceStatus: elapsed >= this.config.faceAbsentThresholdMs ? 'absent' : 'checking', lightingStatus: 'good', faceCount: 0 });
    if (elapsed >= this.config.faceAbsentThresholdMs) {
      this.emitEvent('face_absent', {
        durationMs: elapsed,
        warningText: 'No face detected for several seconds. Stay centered on camera.'
      });
    }
  }

  handleCameraDisconnect() {
    if (this.disposed || this.degradedReason === 'camera_disconnected') return;
    this.accumulateTick();
    this.degradedReason = 'camera_disconnected';
    this.setState('degraded');
    this.onStatusDetail({ faceStatus: 'disconnected', lightingStatus: 'unknown', faceCount: 0 });
    this.emitEvent('camera_disconnected', {
      ignoreCooldown: true,
      warningText: 'Camera disconnected. Browser monitoring remains active.'
    });
  }

  async start() {
    if (this.disposed || this.state === 'initializing' || this.state === 'active') return false;
    const token = ++this.initToken;
    this.setState('initializing');
    this.lastTickAt = Date.now();
    this.installBrowserListeners();

    this.flushTimer = setInterval(() => { void this.flush(); }, this.config.flushIntervalMs);
    this.flushTimer.unref?.();

    let stream = null;
    try {
      if (!this.mediaDevices?.getUserMedia) throw Object.assign(new Error('Camera unavailable'), { name: 'NotFoundError' });
      stream = await this.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false
      });
    } catch (err) {
      if (this.disposed || token !== this.initToken) {
        stream?.getTracks?.().forEach(t => t.stop());
        return false;
      }
      const mapped = mapMediaPermissionError(err);
      this.degradedReason = mapped.status === 'denied' ? 'camera_denied' : 'camera_disconnected';
      this.setState('degraded');
      this.onStatusDetail({ faceStatus: 'unavailable', lightingStatus: 'unknown', faceCount: 0 });
      this.emitEvent('camera_disconnected', { ignoreCooldown: true, warningText: mapped.message });
      return false;
    }

    if (this.disposed || token !== this.initToken) {
      stream.getTracks().forEach(t => t.stop());
      return false;
    }

    this.stream = stream;
    for (const track of stream.getVideoTracks()) {
      track.onended = () => this.handleCameraDisconnect();
    }
    if (this.videoEl) this.attachVideoElement(this.videoEl);

    let detector = null;
    try {
      detector = await createMediaPipeFaceDetector({ loadVision: this.loadVision, runningMode: 'VIDEO', config: this.config });
    } catch {
      if (this.disposed || token !== this.initToken) {
        try { detector?.close?.(); } catch {}
        return false;
      }
      this.degradedReason = 'model_unavailable';
      this.setState('degraded');
      this.onStatusDetail({ faceStatus: 'model_unavailable', lightingStatus: 'unknown', faceCount: 0 });
      this.emitEvent('model_unavailable', {
        ignoreCooldown: true,
        warningText: 'Face detector model could not load. Camera preview and browser monitoring stay active.'
      });
      return false;
    }

    if (this.disposed || token !== this.initToken) {
      try { detector.close?.(); } catch {}
      return false;
    }

    this.detector = detector;
    this.degradedReason = null;
    this.accumulateTick();
    this.setState('active');
    this.sampleTimer = setInterval(() => this.sampleFrame(), this.config.sampleIntervalMs);
    this.sampleTimer.unref?.();
    return true;
  }

  async flush() {
    if (this.inFlightFlush) return this.inFlightFlush;
    this.accumulateTick();
    const events = this.pendingEvents.splice(0, 25);
    const activeDeltaMs = Math.round(this.activeDeltaMs);
    const degradedDeltaMs = Math.round(this.degradedDeltaMs);
    this.activeDeltaMs = 0;
    this.degradedDeltaMs = 0;

    const statusChanged = this.state !== this.lastSentStatus;
    if (!events.length && activeDeltaMs === 0 && degradedDeltaMs === 0 && !statusChanged && !this.degradedReason) {
      return null;
    }

    const payload = {
      ...(events.length && { events }),
      ...((activeDeltaMs > 0 || degradedDeltaMs > 0 || this.degradedReason) && {
        coverage: {
          activeDeltaMs,
          degradedDeltaMs,
          ...(this.degradedReason && { degradedReason: this.degradedReason })
        }
      }),
      detectorStatus: this.state === 'disabled' ? 'stopped' : this.state
    };
    const key = createUuid();

    const p = (async () => {
      try {
        const res = await this.onFlush(payload, key);
        this.lastSentStatus = this.state;
        return res;
      } catch {
        // Restore queued events/deltas on transient failure so next flush catches up.
        if (events.length) this.pendingEvents.unshift(...events);
        this.activeDeltaMs += activeDeltaMs;
        this.degradedDeltaMs += degradedDeltaMs;
        return null;
      } finally {
        if (this.inFlightFlush === p) this.inFlightFlush = null;
      }
    })();

    this.inFlightFlush = p;
    return p;
  }

  async stopAndFlush() {
    this.accumulateTick();
    clearInterval(this.sampleTimer);
    this.sampleTimer = null;
    if (this.state !== 'disabled' && this.state !== 'error') {
      this.setState('stopped');
    }
    await this.flush();
    await this.dispose({ flushRemaining: false });
  }

  async dispose({ flushRemaining = false } = {}) {
    if (this.disposed) return;
    if (flushRemaining) {
      await this.flush().catch(() => {});
    }
    this.disposed = true;
    this.initToken += 1;

    clearInterval(this.sampleTimer);
    clearInterval(this.flushTimer);
    clearTimeout(this.blurTimer);
    clearTimeout(this.tabTimer);
    this.sampleTimer = null;
    this.flushTimer = null;
    this.blurTimer = null;
    this.tabTimer = null;

    if (this.boundListeners) {
      this.boundListeners();
      this.boundListeners = null;
    }
    if (this.videoEl) {
      try { this.videoEl.pause?.(); this.videoEl.srcObject = null; } catch {}
      this.videoEl = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        try { track.stop(); } catch {}
      }
      this.stream = null;
    }
    if (this.detector) {
      try { this.detector.close?.(); } catch {}
      this.detector = null;
    }
    if (this.canvas) {
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas = null;
    }
    this.state = 'stopped';
    this.onState('stopped');
  }
}

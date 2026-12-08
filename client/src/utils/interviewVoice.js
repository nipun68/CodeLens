export const CONVERSATION_STATES = Object.freeze([
  'connecting',
  'listening',
  'processing',
  'speaking',
  'paused',
  'disconnected',
  'completed'
]);

let sharedAudioCtx = null;

export function unlockBrowserAudio() {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    const buf = sharedAudioCtx.createBuffer(1, 1, 22050);
    const src = sharedAudioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(sharedAudioCtx.destination);
    src.start(0);
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function mapMicError(err) {
  if (typeof err === 'string' && err.trim()) return `${err.trim()}. Switched to text mode.`;
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission was denied. Switched to text mode so you can continue typing.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was detected. Switched to text mode.';
  }
  if (name === 'NotReadableError') {
    return 'Microphone is busy in another app. Switched to text mode.';
  }
  return err?.message || 'Microphone unavailable. Switched to text mode.';
}

export async function listAudioInputDevices() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter(d => d.kind === 'audioinput')
    .map((d, idx) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${idx + 1}` }));
}

export async function requestMicrophoneAccess(deviceId = '') {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Browser microphone APIs are unavailable in this environment.');
  }
  const constraints = {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const devices = await listAudioInputDevices();
  return { stream, devices };
}

export class VoiceSessionController {
  constructor({
    fetchToken,
    onState,
    onCaption,
    onTranscript,
    onLevel,
    onSilence,
    onError,
    silenceMs = 2200,
    speechThreshold = 0.035,
    loadSdk = () => import('microsoft-cognitiveservices-speech-sdk')
  }) {
    this.fetchToken = fetchToken;
    this.onState = onState || (() => {});
    this.onCaption = onCaption || (() => {});
    this.onTranscript = onTranscript || (() => {});
    this.onLevel = onLevel || (() => {});
    this.onSilence = onSilence || (() => {});
    this.onError = onError || (() => {});
    this.silenceMs = silenceMs;
    this.speechThreshold = speechThreshold;
    this.loadSdk = loadSdk;

    this.state = 'disconnected';
    this.muted = false;
    this.echoGuard = false;
    this.stream = null;
    this.audioCtx = null;
    this.vadTimer = null;
    this.recognizer = null;
    this.audioEl = null;
    this.audioUrl = null;
    this.audioSource = null;
    this.connecting = false;
    this.ttsAbort = null;
    this.refreshTimer = null;
    this.echoTimer = null;
    this.reconnectCount = 0;
    this.seenResultIds = new Set();
    this.hasSpokenInTurn = false;
    this.silenceFired = false;
    this.lastSpeechAt = 0;
    this.deviceId = '';
    this.disposed = false;
  }

  setState(next) {
    if (this.disposed && next !== 'completed' && next !== 'disconnected') return;
    this.state = next;
    this.onState(next);
  }

  async connect({ deviceId = '', silentIfUnavailable = false } = {}) {
    if (this.disposed) return false;
    this.deviceId = deviceId;
    this.connecting = true;
    this.setState('connecting');
    try {
      const { stream } = await requestMicrophoneAccess(deviceId);
      if (this.disposed) {
        stream.getTracks().forEach(t => t.stop());
        return false;
      }
      this.stopStreamOnly();
      this.stream = stream;
      this.startVadMonitor(stream);
      await this.startRecognizer();
      this.reconnectCount = 0;
      this.connecting = false;
      if (this.muted) this.setState('paused');
      else if (!this.echoGuard) this.setState('listening');
      return true;
    } catch (err) {
      this.stopRecognitionOnly();
      this.stopStreamOnly();
      this.setState('disconnected');
      if (!silentIfUnavailable) this.onError(mapMicError(err));
      return false;
    } finally {
      this.connecting = false;
    }
  }

  async startRecognizer() {
    this.stopRecognitionOnly();
    const auth = await this.fetchToken();
    if (this.disposed) return;

    const sdkModule = await this.loadSdk();
    const sdk = sdkModule.default || sdkModule;
    let speechConfig;
    if (auth.endpoint) {
      const host = new URL(auth.endpoint).host;
      const sttPath = host.endsWith('.cognitiveservices.azure.com')
        ? '/stt/speech/recognition/conversation/cognitiveservices/v1'
        : '/speech/recognition/conversation/cognitiveservices/v1';
      speechConfig = sdk.SpeechConfig.fromEndpoint(
        new URL(`wss://${host}${sttPath}?language=${encodeURIComponent(auth.locale || 'en-US')}`),
        ''
      );
      speechConfig.authorizationToken = auth.token;
    } else {
      speechConfig = sdk.SpeechConfig.fromAuthorizationToken(auth.token, auth.region);
    }
    speechConfig.speechRecognitionLanguage = auth.locale || 'en-US';

    const audioConfig = (typeof MediaStream !== 'undefined' && this.stream instanceof MediaStream && sdk.AudioConfig.fromStreamInput)
      ? sdk.AudioConfig.fromStreamInput(this.stream)
      : this.deviceId
        ? sdk.AudioConfig.fromMicrophoneInput(this.deviceId)
        : sdk.AudioConfig.fromDefaultMicrophoneInput();

    const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
    this.recognizer = recognizer;

    recognizer.recognizing = (_sender, event) => {
      if (this.disposed || this.muted || this.echoGuard) return;
      const text = event?.result?.text || '';
      if (text) this.onCaption(text);
    };

    recognizer.recognized = (_sender, event) => {
      if (this.disposed || this.muted || this.echoGuard) return;
      const res = event?.result;
      const text = res?.text?.trim();
      if (!text) return;
      if (res.resultId) {
        if (this.seenResultIds.has(res.resultId)) return;
        this.seenResultIds.add(res.resultId);
        if (this.seenResultIds.size > 100) this.seenResultIds.clear();
      }
      this.onCaption('');
      this.onTranscript(text);
    };

    recognizer.canceled = (_sender, event) => {
      if (this.disposed) return;
      if (event?.reason === sdk.CancellationReason?.Error && this.reconnectCount < 2) {
        this.reconnectCount += 1;
        this.setState('connecting');
        this.startRecognizer()
          .then(() => { if (!this.disposed && !this.muted && !this.echoGuard) this.setState('listening'); })
          .catch(err => {
            this.setState('disconnected');
            this.onError(err?.message || 'Voice connection dropped. Continue in text mode.');
          });
      } else if (event?.reason === sdk.CancellationReason?.Error) {
        this.setState('disconnected');
        this.onError('Voice stream disconnected. Continue in text mode or reconnect.');
      }
    };

    if (!this.muted && !this.echoGuard) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Voice connection timed out')), 12000);
        recognizer.startContinuousRecognitionAsync(
          () => { clearTimeout(timer); resolve(); },
          err => { clearTimeout(timer); reject(err); }
        );
      });
    }

    clearTimeout(this.refreshTimer);
    const refreshMs = Math.max(30000, ((auth.expiresInSeconds || 540) - 45) * 1000);
    this.refreshTimer = setTimeout(() => {
      if (!this.disposed && this.recognizer === recognizer) {
        this.fetchToken()
          .then(nextAuth => {
            if (this.recognizer) this.recognizer.authorizationToken = nextAuth.token;
          })
          .catch(() => {});
      }
    }, refreshMs);
    this.refreshTimer.unref?.();
  }

  startVadMonitor(stream) {
    const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      this.audioCtx = ctx;
      this.vadTimer = setInterval(() => {
        if (this.disposed || this.muted || this.echoGuard || this.state !== 'listening') {
          this.onLevel(0);
          return;
        }
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        this.onLevel(Math.min(100, Math.round(rms * 350)));
        if (rms >= this.speechThreshold) {
          this.hasSpokenInTurn = true;
          this.silenceFired = false;
          this.lastSpeechAt = Date.now();
        } else if (this.hasSpokenInTurn && !this.silenceFired && Date.now() - this.lastSpeechAt >= this.silenceMs) {
          this.silenceFired = true;
          this.hasSpokenInTurn = false;
          this.onSilence();
        }
      }, 120);
    } catch {
      this.onLevel(0);
    }
  }

  resetTurnVad() {
    this.hasSpokenInTurn = false;
    this.silenceFired = false;
    this.lastSpeechAt = 0;
    this.onCaption('');
  }

  async setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) track.enabled = !this.muted;
    }
    if (this.muted) {
      this.onLevel(0);
      this.onCaption('');
      await this.pauseRecognition();
      if (this.state !== 'speaking' && this.state !== 'completed') this.setState('paused');
    } else if (this.recognizer && !this.echoGuard) {
      await this.resumeRecognition();
      this.setState('listening');
    }
  }

  async pauseRecognition() {
    if (!this.recognizer) return;
    await new Promise(resolve => {
      try { this.recognizer.stopContinuousRecognitionAsync(resolve, resolve); } catch { resolve(); }
    });
  }

  async resumeRecognition() {
    if (!this.recognizer || this.muted || this.echoGuard || this.disposed) return;
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 4000);
      try {
        this.recognizer.startContinuousRecognitionAsync(
          () => { clearTimeout(timer); resolve(); },
          () => { clearTimeout(timer); resolve(); }
        );
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  finishPlaybackTransition(delayMs) {
    if (this.disposed) return;
    if (this.state === 'speaking') {
      this.setState(this.muted ? 'paused' : (this.recognizer ? 'listening' : (this.connecting ? 'connecting' : 'disconnected')));
    }
    this.echoTimer = setTimeout(async () => {
      this.echoGuard = false;
      if (this.disposed || this.state === 'completed') return;
      if (!this.muted && this.recognizer) {
        await this.resumeRecognition();
        if (!this.disposed && !this.muted && !this.echoGuard && !this.connecting && this.state === 'connecting') {
          this.setState('listening');
        }
      }
    }, delayMs);
  }

  async playAudioBlob(fetchAudio) {
    this.cancelPlayback({ resumeListening: false });
    clearTimeout(this.echoTimer);
    this.echoGuard = true;
    this.setState('speaking');
    await this.pauseRecognition();
    const controller = new AbortController();
    this.ttsAbort = controller;
    try {
      const { blob } = await fetchAudio(controller.signal);
      if (controller.signal.aborted || this.disposed) return;
      if (sharedAudioCtx && sharedAudioCtx.state !== 'closed' && typeof blob.arrayBuffer === 'function') {
        if (sharedAudioCtx.state === 'suspended') await sharedAudioCtx.resume().catch(() => {});
        const audioBuf = await sharedAudioCtx.decodeAudioData(await blob.arrayBuffer());
        if (controller.signal.aborted || this.disposed) return;
        const source = sharedAudioCtx.createBufferSource();
        source.buffer = audioBuf;
        source.connect(sharedAudioCtx.destination);
        this.audioSource = source;
        await new Promise(resolve => {
          source.onended = resolve;
          source.start(0);
        });
      } else {
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        this.audioUrl = url;
        this.audioEl = audio;
        await new Promise((resolve, reject) => {
          audio.onended = resolve;
          audio.onerror = () => reject(new Error('Audio playback failed.'));
          audio.play().catch(err => {
            if (err?.name === 'NotAllowedError') {
              reject(Object.assign(new Error('Browser blocked automatic playback. Click "Replay question" to hear the prompt.'), { autoplayBlocked: true }));
            } else {
              reject(err);
            }
          });
        });
      }
    } finally {
      if (this.ttsAbort === controller) this.ttsAbort = null;
      this.cleanupAudioElement();
      if (!this.disposed) {
        this.finishPlaybackTransition(280);
      }
    }
  }

  cancelPlayback({ resumeListening = true } = {}) {
    clearTimeout(this.echoTimer);
    if (this.ttsAbort) {
      this.ttsAbort.abort();
      this.ttsAbort = null;
    }
    this.cleanupAudioElement();
    if (resumeListening && !this.disposed) {
      if (this.state !== 'completed') {
        this.setState(this.muted ? 'paused' : (this.recognizer ? 'listening' : (this.connecting ? 'connecting' : 'disconnected')));
      }
      this.finishPlaybackTransition(250);
    }
  }

  cleanupAudioElement() {
    if (this.audioSource) {
      try { this.audioSource.onended = null; this.audioSource.stop(); this.audioSource.disconnect(); } catch {}
      this.audioSource = null;
    }
    if (this.audioEl) {
      try { this.audioEl.pause(); this.audioEl.src = ''; } catch {}
      this.audioEl = null;
    }
    if (this.audioUrl) {
      URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = null;
    }
  }

  stopRecognitionOnly() {
    clearTimeout(this.refreshTimer);
    if (this.recognizer) {
      const rec = this.recognizer;
      this.recognizer = null;
      try { rec.stopContinuousRecognitionAsync(() => { try { rec.close(); } catch {} }, () => { try { rec.close(); } catch {} }); } catch {}
    }
  }

  stopStreamOnly() {
    clearInterval(this.vadTimer);
    this.vadTimer = null;
    if (this.audioCtx) {
      try { this.audioCtx.close(); } catch {}
      this.audioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.onLevel(0);
  }

  dispose(finalState = 'disconnected') {
    this.disposed = true;
    clearTimeout(this.echoTimer);
    this.cancelPlayback({ resumeListening: false });
    this.stopRecognitionOnly();
    this.stopStreamOnly();
    this.state = finalState;
    this.onState(finalState);
  }
}

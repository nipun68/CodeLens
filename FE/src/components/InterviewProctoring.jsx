import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Camera, CameraOff, Maximize2, Minimize2, ShieldCheck } from 'lucide-react';
import { Button } from '../components.jsx';
import { runProctoringReadinessCheck } from '../utils/interviewProctoring.js';

const label = value => String(value || '').replaceAll('-', ' ').replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase());
const formatDuration = ms => {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
};

const FACE_LABELS = {
  checking: 'Checking face…',
  present: 'Face centered',
  absent: 'No face detected',
  multiple: 'Multiple faces',
  low_light: 'Low light',
  paused: 'Camera paused',
  disconnected: 'Camera dropped',
  model_unavailable: 'Browser monitor only',
  unavailable: 'No camera'
};

export function ProctoringSetup({ settings, onChange, includeVoice, busy }) {
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState(null);
  const previewVideoRef = useRef(null);
  const cleanupRef = useRef(null);

  function stopPreview() {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = null;
    }
  }

  useEffect(() => () => stopPreview(), []);

  useEffect(() => {
    if (!settings.enabled || busy) {
      stopPreview();
      if (!settings.enabled) setCheckResult(null);
    }
  }, [settings.enabled, busy]);

  useEffect(() => {
    if (previewVideoRef.current && checkResult?.stream) {
      previewVideoRef.current.srcObject = checkResult.stream;
      previewVideoRef.current.play?.().catch(() => {});
    }
  }, [checkResult?.stream]);

  async function handleReadinessCheck() {
    if (checking || busy) return;
    stopPreview();
    setChecking(true);
    try {
      const res = await runProctoringReadinessCheck({ checkMic: true });
      cleanupRef.current = res.cleanup;
      setCheckResult(res);
      onChange({
        readiness: {
          cameraPermission: res.cameraPermission,
          micPermission: res.micPermission,
          faceCheckPassed: res.faceCheckPassed,
          lightingStatus: res.lightingStatus
        },
        ...(res.cameraPermission === 'denied' && { enabled: false, consentAccepted: false })
      });
    } finally {
      setChecking(false);
    }
  }

  const cameraDenied = settings.readiness?.cameraPermission === 'denied' || settings.readiness?.cameraPermission === 'unavailable';

  return <div className="interview-proctor-setup">
    <label className="interview-toggle">
      <input
        type="checkbox"
        checked={Boolean(settings.enabled)}
        disabled={!!busy || checking}
        onChange={e => onChange({ enabled: e.target.checked, consentAccepted: e.target.checked })}
      />
      Enable proctored practice mode (optional)
    </label>
    <small className="muted">
      Monitored locally during practice: single vs. multiple face presence, prolonged absence, camera lighting/disconnects, tab switches, sustained focus loss, fullscreen exits, and coding editor paste counts.
      Webcam frames, video recordings, biometric IDs, and clipboard contents are never uploaded or stored; only lightweight event counts and timestamps are kept with your private report until retention expiry.
    </small>

    {settings.enabled && <div className="interview-proctor-check">
      <div className="interview-btn-row">
        <Button type="button" variant="secondary" icon={Camera} busy={checking} disabled={!!busy} onClick={handleReadinessCheck}>
          {checkResult ? 'Re-run readiness check' : 'Run camera & mic readiness check'}
        </Button>
        {settings.readiness?.cameraPermission !== 'skipped' && <span className="interview-badge">
          Camera: {label(settings.readiness.cameraPermission)} · Mic: {label(settings.readiness.micPermission)}
        </span>}
      </div>

      {checkResult?.stream && <div className="interview-proctor-preview-row">
        <video ref={previewVideoRef} className="interview-proctor-preview" muted playsInline aria-label="Camera readiness preview" />
        <div className="interview-proctor-preview-meta">
          <strong>{checkResult.faceCheckPassed ? 'Single face ready' : 'Check framing'}</strong>
          <small className="muted">
            Faces: {checkResult.faceCount} · Lighting: {label(checkResult.lightingStatus)}
            {includeVoice ? ` · Voice mic: ${label(checkResult.micPermission)}` : ''}
          </small>
          {checkResult.warning && <small role="status">{checkResult.warning}</small>}
        </div>
      </div>}

      {checkResult && !checkResult.stream && checkResult.warning && <p className="interview-notice" role="status">
        {checkResult.warning}
      </p>}
    </div>}

    {cameraDenied && !settings.enabled && <p className="interview-notice" role="status">
      Camera access was {settings.readiness.cameraPermission}. Continuing in unproctored practice mode with full feedback and coding support.
    </p>}
  </div>;
}

export function ProctorMonitorStrip({ state, detail, warning, paused, onTogglePause, videoRef, fullscreen, onToggleFullscreen }) {
  return <aside className="interview-proctor-aside" aria-label="Proctored practice monitor">
    <div className="interview-proctor-video-box">
      {!paused && state !== 'degraded' && state !== 'error' && state !== 'stopped' ? (
        <video ref={videoRef} className="interview-proctor-feed" muted playsInline aria-label="Live local proctoring preview" />
      ) : (
        <div className="interview-proctor-feed is-off" aria-hidden="true"><CameraOff size={22} /></div>
      )}
    </div>
    <div className="interview-proctor-info">
      <div className="interview-btn-row">
        <span className="interview-proctor-title"><ShieldCheck size={15} /> Proctored</span>
        <span className={`interview-proctor-state state-${state}`} role="status">{label(state)}</span>
      </div>
      {detail?.faceStatus && <span className="interview-badge">{FACE_LABELS[detail.faceStatus] || label(detail.faceStatus)}</span>}
      <small className="muted">Local CV only; frames never leave your device.</small>
      {warning?.message && <p className="interview-proctor-warn" role="status">
        <AlertTriangle size={14} /> <span>{warning.message}</span>
      </p>}
    </div>
    <div className="interview-proctor-actions">
      <Button type="button" variant="ghost" icon={paused ? Camera : CameraOff} onClick={onTogglePause}>
        {paused ? 'Resume' : 'Pause'}
      </Button>
      <Button type="button" variant="ghost" icon={fullscreen ? Minimize2 : Maximize2} onClick={onToggleFullscreen}>
        {fullscreen ? 'Exit full' : 'Fullscreen'}
      </Button>
    </div>
  </aside>;
}

export function MonitoringReportSection({ summary }) {
  if (!summary?.enabled) return null;
  const counts = Object.entries(summary.eventCounts || {});
  return <section className="interview-proctor-report">
    <div className="interview-coding-head">
      <div>
        <span className="eyebrow">Practice monitoring summary</span>
        <h3>Camera &amp; browser signals (informational)</h3>
      </div>
      <div className="interview-score">
        <strong>{summary.coveragePercent ?? 0}<small>%</small></strong>
        <span>{formatDuration(summary.activeMs)} active · {summary.interruptions ?? 0} interruptions</span>
      </div>
    </div>
    <p className="muted">{summary.disclaimer}</p>
    {counts.length > 0 ? <ul className="interview-proctor-counts">
      {counts.map(([type, count]) => <li key={type}><span>{label(type)}</span><strong>{count}</strong></li>)}
    </ul> : <p className="muted">No monitoring alerts were recorded during this session.</p>}
    {summary.timeline?.length > 0 && <ul className="interview-submissions">
      {summary.timeline.map((ev, i) => <li key={`${ev.type}-${i}`}>
        <span><strong>{label(ev.type)}</strong> ({ev.source})</span>
        <span>{new Date(ev.occurredAt).toLocaleTimeString()}{ev.durationMs ? ` · ${formatDuration(ev.durationMs)}` : ''}</span>
      </li>)}
    </ul>}
    {summary.recommendations?.length > 0 && <div className="interview-proctor-recs">
      <h4>Practical setup tips</h4>
      <ul>{summary.recommendations.map(rec => <li key={rec}>{rec}</li>)}</ul>
    </div>}
  </section>;
}

import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Clock, History, LockKeyhole, Play, Square, Volume2 } from 'lucide-react';
import { api, apiBlob } from '../api.js';
import { Button, EmptyState, Field, PageHeading } from '../components.jsx';
import AiUsageIndicator from '../components/AiUsageIndicator.jsx';
import { unlockBrowserAudio } from '../utils/interviewVoice.js';
import { ProctoringSetup } from '../components/InterviewProctoring.jsx';
import { InterviewRoom, InterviewReport, label } from './InterviewRoom.jsx';
import './interviewStudio.css';

const ResumeSetupPanel = lazy(() => import('../components/ResumeSetupPanel.jsx'));

const root = '/interviews';
const topics = ['algorithms', 'databases', 'systems'];
const DEFAULT_TYPES = [
  { id: 'warm_up', label: 'Warm-up', description: 'Supportive introductory and core fundamentals with gentle guidance.', supportsCoding: false },
  { id: 'technical', label: 'Technical', description: 'Role-specific concepts, internals, practical engineering, and trade-offs.', supportsCoding: true },
  { id: 'hr', label: 'HR', description: 'Motivation, career goals, collaboration, and workplace professionalism.', supportsCoding: false },
  { id: 'behavioral', label: 'Behavioral', description: 'Situational prompts assessed with a structured STAR rubric.', supportsCoding: false },
  { id: 'coding', label: 'Coding', description: 'Multi-language algorithmic problems verified via Judge0 test suites.', supportsCoding: true },
  { id: 'resume_deep_dive', label: 'Resume Deep Dive', description: 'Project decisions, ownership, implementation details, and outcomes.', supportsCoding: false },
  { id: 'mixed', label: 'Mixed', description: 'Balanced simulation across technical, resume, behavioral, and coding.', supportsCoding: true },
];

function message(e) {
  if (e.code === 'INTERVIEW_EXECUTION_UNAVAILABLE') return 'Code execution service is temporarily unavailable. Your draft stays in this page; retry shortly.';
  if (e.code === 'AI_QUOTA_EXHAUSTED') return 'Your shared AI allowance is exhausted. You can still open saved interviews and completed reports.';
  if (e.status === 429) return 'Too many requests. Wait a moment before retrying.';
  if (e.status === 409) return 'This interview may have advanced in another tab or is still processing. Refresh the session before retrying.';
  if (e.name === 'TimeoutError') return 'The request timed out. Reload the session or retry the same action to check its result.';
  if (e.status === 503) return 'Interview service is unavailable. Your saved progress is kept; try again shortly.';
  return e.message || 'Could not reach Interview Studio.';
}

function useRead(path, version = 0) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({});
  const lastPath = useRef(path);
  useEffect(() => {
    const controller = new AbortController();
    if (lastPath.current !== path) {
      lastPath.current = path;
      setResult({});
    }
    api(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(data => { if (!controller.signal.aborted) setResult({ data }); })
      .catch(error => { if (!controller.signal.aborted) setResult(prev => ({ ...prev, error })); });
    return () => controller.abort();
  }, [path, attempt, version]);
  return { ...result, retry: () => setAttempt(n => n + 1) };
}

function ReadError({ resource }) {
  return <div className="interview-notice" role="alert">{message(resource.error)} <Button variant="ghost" onClick={resource.retry}>Retry</Button></div>;
}

function Configuration({ intent, busy, exhausted, speechStatus, voiceSettings, onVoiceChange, proctorSettings, onProctorChange, onStart, onDiscard }) {
  const goal = useRead('/ai/career-goal');
  const typesMeta = useRead('/interviews/types');
  const latestResume = useRead('/interviews/resume/latest');
  const catalog = goal.data?.goal?.catalog?.filter(r => r.id !== 'custom') || [];
  const interviewTypes = typesMeta.data?.types?.length ? typesMeta.data.types : DEFAULT_TYPES;
  const difficultyOptions = typesMeta.data?.difficulties?.length ? typesMeta.data.difficulties : ['easy', 'medium', 'hard', 'adaptive'];
  const [edits, edit] = useState({});
  const [resumeOverride, setResumeOverride] = useState(undefined);
  const [previewState, setPreviewState] = useState({ busy: false, playing: false, error: '' });
  const previewRef = useRef({ abort: null, audio: null, url: null });
  const defaults = goal.data?.goal;
  const activeResume = resumeOverride !== undefined ? resumeOverride : (latestResume.data?.profile || null);
  const settings = intent?.settings || {
    role: catalog.find(r => r.id === defaults?.targetRole)?.id || catalog[0]?.id || '',
    customRole: '',
    targetCompany: '',
    jobDescription: '',
    interviewMode: 'topic',
    interviewType: 'technical',
    experienceLevel: defaults?.experienceLevel || 'beginner',
    difficulty: 'medium',
    topics: ['algorithms'],
    durationMinutes: 15,
    includeCoding: true,
    ...edits
  };
  const selectedType = interviewTypes.find(t => t.id === settings.interviewType) || interviewTypes[1] || DEFAULT_TYPES[1];
  const effectiveCoding = Boolean(selectedType?.supportsCoding && settings.includeCoding);
  const change = (key, value) => edit(old => ({ ...old, [key]: value }));
  const voices = speechStatus?.voices || [];
  const speechReady = Boolean(speechStatus?.configured);
  const isCustomRole = settings.role === 'custom';
  const roleDisplay = isCustomRole ? (settings.customRole?.trim() || 'Custom role') : (catalog.find(r => r.id === settings.role)?.title || label(settings.role));
  const missingCustomRole = isCustomRole && !settings.customRole?.trim();
  const missingResume = settings.interviewMode === 'resume' && !activeResume?.id;
  const needsResumeForDeepDive = settings.interviewType === 'resume_deep_dive' && !activeResume?.id;

  function stopPreview() {
    previewRef.current.abort?.abort();
    previewRef.current.abort = null;
    if (previewRef.current.audio) {
      try { previewRef.current.audio.pause(); previewRef.current.audio.src = ''; } catch {}
      previewRef.current.audio = null;
    }
    if (previewRef.current.url) {
      URL.revokeObjectURL(previewRef.current.url);
      previewRef.current.url = null;
    }
    setPreviewState(s => ({ ...s, busy: false, playing: false }));
  }

  useEffect(() => () => stopPreview(), []);

  async function togglePreview() {
    if (previewState.playing || previewState.busy) return stopPreview();
    unlockBrowserAudio();
    const controller = new AbortController();
    previewRef.current.abort = controller;
    setPreviewState({ busy: true, playing: false, error: '' });
    try {
      const { blob } = await apiBlob('/interviews/speech/preview', {
        method: 'POST',
        body: { voiceId: voiceSettings.voiceId },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
      });
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      previewRef.current.url = url;
      previewRef.current.audio = audio;
      setPreviewState({ busy: false, playing: true, error: '' });
      await new Promise((resolve, reject) => {
        audio.onended = resolve;
        audio.onerror = () => reject(new Error('Preview playback failed.'));
        audio.play().catch(reject);
      });
    } catch (e) {
      if (!controller.signal.aborted) setPreviewState({ busy: false, playing: false, error: e.message || 'Voice preview unavailable.' });
    } finally {
      if (previewRef.current.abort === controller) stopPreview();
    }
  }

  return <section className="card interview-config">
    <span className="eyebrow">Session brief</span><h2>Design your interview</h2>
    <p className="muted">Choose a mode, interview type, role, and target context.</p>
    {goal.error && <ReadError resource={goal} />}
    <form onSubmit={e => {
      e.preventDefault();
      stopPreview();
      if (voiceSettings.enabled) unlockBrowserAudio();
      onStart({
        ...settings,
        customRole: isCustomRole ? settings.customRole?.trim() : '',
        targetCompany: settings.targetCompany?.trim() || '',
        jobDescription: settings.jobDescription?.trim() || '',
        includeCoding: effectiveCoding,
        resumeProfileId: settings.interviewMode === 'resume' ? activeResume?.id : undefined,
      });
    }}>
      <fieldset disabled={!!busy || !!intent}>
        <fieldset className="interview-mode-switch"><legend>Personalization mode</legend>
          <div className="interview-topics">
            <label>
              <input type="radio" name="interviewMode" value="topic" checked={settings.interviewMode === 'topic'}
                onChange={() => change('interviewMode', 'topic')} />
              Topic-based
            </label>
            <label>
              <input type="radio" name="interviewMode" value="resume" checked={settings.interviewMode === 'resume'}
                onChange={() => edit(old => ({
                  ...old,
                  interviewMode: 'resume',
                  interviewType: old.interviewType || (settings.interviewType === 'technical' ? 'resume_deep_dive' : settings.interviewType)
                }))} />
              Resume-based (PDF / DOCX)
            </label>
          </div>
        </fieldset>

        {settings.interviewMode === 'resume' && <Suspense fallback={<p className="muted" role="status">Loading resume tools…</p>}>
          <ResumeSetupPanel profile={activeResume} onProfileChange={setResumeOverride}
            limits={typesMeta.data?.resumeLimits} disabled={!!busy || !!intent} />
        </Suspense>}

        <fieldset className="interview-type-fieldset"><legend>Interview type</legend>
          <div className="interview-type-grid">
            {interviewTypes.map(type => <label key={type.id} className="interview-type-card">
              <div className="interview-problem-meta">
                <span><input type="radio" name="interviewType" value={type.id}
                  checked={settings.interviewType === type.id}
                  onChange={() => edit(old => ({
                    ...old,
                    interviewType: type.id,
                    ...(type.id === 'resume_deep_dive' ? { interviewMode: 'resume' } : {}),
                    includeCoding: type.supportsCoding ? (old.includeCoding ?? (type.id === 'coding' || type.id === 'technical' || type.id === 'mixed')) : false,
                  }))} /> <strong>{type.label}</strong></span>
                {type.supportsCoding && <span className="interview-badge">Coding</span>}
              </div>
              <small className="muted">{type.description}</small>
            </label>)}
          </div>
        </fieldset>

        <div className="interview-pair">
          <Field label="Target role"><select value={settings.role} required onChange={e => change('role', e.target.value)}>
            {!catalog.length && settings.role !== 'custom' && <option value={settings.role}>{settings.role ? label(settings.role) : 'Loading roles…'}</option>}
            {catalog.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
            <option value="custom">Custom role…</option>
          </select></Field>
          <Field label="Target company (optional)">
            <input type="text" maxLength={80} value={settings.targetCompany || ''} placeholder="e.g. Stripe, Atlassian, early-stage SaaS"
              onChange={e => change('targetCompany', e.target.value)} />
          </Field>
        </div>

        {isCustomRole && <Field label="Custom target role">
          <input type="text" maxLength={80} required value={settings.customRole || ''}
            placeholder="e.g. Distributed Systems Engineer" onChange={e => change('customRole', e.target.value)} />
        </Field>}

        <div className="interview-pair">
          <Field label="Experience"><select value={settings.experienceLevel} onChange={e => change('experienceLevel', e.target.value)}>
            {['beginner', 'intermediate', 'advanced'].map(v => <option key={v} value={v}>{label(v)}</option>)}
          </select></Field>
          <Field label="Difficulty"><select value={settings.difficulty} onChange={e => change('difficulty', e.target.value)}>
            {difficultyOptions.map(v => <option key={v} value={v}>{label(v)}</option>)}
          </select></Field>
        </div>

        <Field label="Job description (optional — analyzed for skill gaps only)">
          <textarea rows="3" maxLength={4000} value={settings.jobDescription || ''}
            placeholder="Paste key responsibilities or required skills from the role description…"
            onChange={e => change('jobDescription', e.target.value)} />
        </Field>

        <fieldset className="interview-topics"><legend>Core focus topics</legend>
          {topics.map(t => <label key={t}><input type="checkbox" checked={settings.topics.includes(t)} onChange={e =>
            change('topics', e.target.checked ? [...settings.topics, t] : settings.topics.filter(x => x !== t))} />{label(t)}</label>)}
        </fieldset>
        <Field label="Duration (minutes)"><input type="number" min="5" max="120" step="1" required value={settings.durationMinutes}
          onChange={e => change('durationMinutes', e.target.value === '' ? '' : Number(e.target.value))} /></Field>
        {selectedType?.supportsCoding ? <label className="interview-toggle"><input type="checkbox" checked={effectiveCoding}
          onChange={e => change('includeCoding', e.target.checked)} />Include coding assessment (Python, JS, Java, C++)</label> :
          <small className="muted">{selectedType.label} interviews stay focused on conversation and structured rubrics; the coding sandbox is disabled.</small>}
        <div className="interview-voice-setup">
          <label className="interview-toggle">
            <input type="checkbox" disabled={!speechReady} checked={Boolean(speechReady && voiceSettings.enabled)}
              onChange={e => onVoiceChange({ enabled: e.target.checked, consentAccepted: e.target.checked })} />
            Enable voice mode (Azure AI Speech)
          </label>
          {speechStatus && !speechReady && <small className="muted">Voice service is not configured on the server; text and coding modes remain available.</small>}
          {speechReady && <>
            <small className="muted">Voice mode streams microphone audio for live captions and plays interviewer prompts. Raw audio is not saved.</small>
            <div className="interview-voice-row">
              <Field label="Interviewer voice">
                <select value={voiceSettings.voiceId} onChange={e => onVoiceChange({ voiceId: e.target.value })}>
                  {voices.map(v => <option key={v.id} value={v.id}>{v.name} ({label(v.gender)} · {v.style})</option>)}
                </select>
              </Field>
              <Button type="button" variant="secondary" icon={previewState.playing ? Square : Volume2} busy={previewState.busy}
                disabled={!!busy} onClick={togglePreview}>
                {previewState.playing ? 'Stop preview' : 'Preview voice'}
              </Button>
            </div>
            {previewState.error && <small role="alert" className="muted">{previewState.error}</small>}
          </>}
        </div>
        <ProctoringSetup settings={proctorSettings} onChange={onProctorChange} includeVoice={voiceSettings.enabled} busy={busy} />
      </fieldset>
      <div className="interview-summary-box">
        <strong>Session plan:</strong> {selectedType.label} · {roleDisplay} · {label(settings.difficulty)} · {settings.durationMinutes || 15} min · {settings.interviewMode === 'resume' ? (activeResume ? `Resume (${activeResume.fileName})` : 'Resume required') : 'Topic-based'} · {effectiveCoding ? 'Coding on' : 'No coding sandbox'}
      </div>
      {(missingResume || needsResumeForDeepDive) && <p className="interview-notice" role="status">Upload and review a PDF or DOCX resume above before starting a {selectedType.label.toLowerCase()} / resume-based interview.</p>}
      <p className="muted">{intent ? 'A start request is saved. Retry it to recover the same interview.' : 'Each generated question and each evaluated answer uses one shared AI interaction.'}</p>
      <Button type="submit" icon={Play} busy={busy === 'Starting interview'}
        disabled={!!busy || !settings.role || missingCustomRole || missingResume || needsResumeForDeepDive || !settings.topics.length || (exhausted && !intent)}>
        {intent ? 'Retry start' : 'Start interview'}
      </Button>
      {intent && <Button type="button" variant="ghost" disabled={!!busy} onClick={onDiscard}>Discard start request</Button>}
    </form>
  </section>;
}

function SessionHistory({ open, busy }) {
  const [cursors, setCursors] = useState([]);
  const cursor = cursors.at(-1);
  const history = useRead(root + (cursor ? `?before=${encodeURIComponent(cursor)}` : ''));
  const { sessions, nextCursor } = history.data || {};
  return <section className="card interview-history">
    <span className="eyebrow">Your archive</span><h2>Interview history</h2>
    {history.error ? <ReadError resource={history} /> : !sessions ? <p role="status">Loading history…</p> : !sessions.length ?
      <EmptyState icon={History} title="No interviews here yet" description="Your sessions and completed reports appear here." /> :
      <ul>{sessions.map(s => <li key={s.id}><div>
        <strong>{s.customRole || label(s.role) || 'Fixed practice'}{s.targetCompany ? ` @ ${s.targetCompany}` : ''}</strong>
        <small>{new Date(s.createdAt).toLocaleDateString()} · {label(s.interviewType || 'technical')}{s.interviewMode === 'resume' ? ' · Resume' : ''} · {s.durationMinutes} min · {s.status === 'completed' ? 'Completed' : 'In progress'}</small>
      </div><Button variant="secondary" disabled={!!busy} onClick={() => open(s.id)}>{s.status === 'completed' ? 'View report' : 'Resume'}</Button></li>)}</ul>}
    <div className="interview-actions">{cursors.length > 0 && <Button variant="ghost" onClick={() => setCursors(c => c.slice(0, -1))}>Newer sessions</Button>}
      {nextCursor && <Button variant="ghost" icon={ArrowRight} onClick={() => setCursors(c => [...c, nextCursor])}>Older sessions</Button>}</div>
  </section>;
}

function loadSaved(key) {
  try { return JSON.parse(sessionStorage.getItem(key)) || {}; } catch { return {}; }
}

function PremiumStudio({ account, navigate }) {
  const storageKey = `codelens.interviews.${account.id}`;
  const saved = useRef(null);
  if (!saved.current) saved.current = loadSaved(storageKey);
  const [intent, setIntent] = useState(saved.current.intent);
  const [session, setSession] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [quotaVersion, setQuotaVersion] = useState(0);
  const access = useRead('/entitlements', quotaVersion);
  const speechStatus = useRead('/interviews/speech/status', quotaVersion);
  const [voiceSettings, setVoiceSettings] = useState({
    enabled: false,
    consentAccepted: false,
    voiceId: 'en-US-AvaMultilingualNeural',
    voiceChosen: false,
    deviceId: ''
  });
  const [proctorSettings, setProctorSettings] = useState({
    enabled: false,
    consentAccepted: false,
    readiness: { cameraPermission: 'skipped', micPermission: 'skipped', faceCheckPassed: false, lightingStatus: 'unknown' }
  });
  const updateProctor = patch => setProctorSettings(prev => ({ ...prev, ...patch }));
  const updateVoice = patch => setVoiceSettings(prev => ({
    ...prev,
    ...patch,
    ...(Object.hasOwn(patch, 'voiceId') && { voiceChosen: true })
  }));
  useEffect(() => {
    const serverDefault = speechStatus.data?.defaultVoiceId;
    if (serverDefault && !voiceSettings.voiceChosen && voiceSettings.voiceId !== serverDefault) {
      setVoiceSettings(prev => ({ ...prev, voiceId: serverDefault }));
    }
  }, [speechStatus.data?.defaultVoiceId]);
  const request = useRef(null);

  function remember(update, required = false) {
    const next = { ...saved.current, ...update };
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); }
    catch (e) { if (required) throw e; }
    saved.current = next;
    setIntent(saved.current.intent);
  }

  async function run(task, path, options = {}) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(task); setError(null);
    try {
      const data = await api(path, { ...options, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(115000)]) });
      if (!controller.signal.aborted) {
        setSession(data.session);
        remember({ id: data.session.id, ...(task === 'Starting interview' && { intent: null }) });
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e);
        if (e.status === 404 && !options.method) { remember({ id: null }); setSession(null); }
        // A lost response doesn't tell us whether the server committed the turn.
        // Reconcile with a read, never a second billable action.
        if (session && options.method && (!e.status || e.status === 409 || e.status >= 500)) {
          try {
            const { session: latest } = await api(`${root}/${session.id}`, {
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
            });
            if (!controller.signal.aborted) {
              setSession(latest);
              if (latest.state !== session.state || latest.lastQuestionId !== session.lastQuestionId ||
                  latest.answered !== session.answered ||
                  latest.answeredQuestionIds?.length !== session.answeredQuestionIds?.length) setError(null);
            }
          } catch { /* Keep the original error and manual refresh action. */ }
        }
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy('');
        if (options.method) setQuotaVersion(n => n + 1);
      }
    }
  }
  const open = id => run('Loading session', `${root}/${encodeURIComponent(id)}`);
  useEffect(() => {
    if (saved.current.id) open(saved.current.id);
    return () => { request.current?.abort(); request.current = null; };
  }, [storageKey]);

  function start(settings) {
    if (request.current) return;
    try {
      const payload = { ...settings };
      if (proctorSettings.enabled && proctorSettings.consentAccepted && proctorSettings.readiness?.cameraPermission !== 'denied') {
        payload.proctoring = {
          enabled: true,
          consentAccepted: true,
          mode: 'proctored_practice',
          readiness: proctorSettings.readiness
        };
      } else if (proctorSettings.readiness?.cameraPermission && proctorSettings.readiness.cameraPermission !== 'skipped') {
        payload.proctoring = {
          enabled: false,
          consentAccepted: false,
          mode: 'unproctored',
          readiness: proctorSettings.readiness
        };
      }
      const ticket = saved.current.intent || { key: crypto.randomUUID(), settings: payload };
      remember({ intent: ticket }, true);
      run('Starting interview', `${root}/adaptive`, { method: 'POST', headers: { 'Idempotency-Key': ticket.key }, body: ticket.settings });
    } catch { setError(new Error('Allow tab storage to start an interview with a recoverable request key.')); }
  }
  const mutate = (task, suffix, method, body) => run(task, `${root}/${session.id}/${suffix}`, { method, body });
  async function runCode(body) {
    if (request.current || !session) return null;
    const controller = new AbortController();
    request.current = controller;
    setBusy('Running public tests'); setError(null);
    try {
      const data = await api(`${root}/${session.id}/code/run`, {
        method: 'POST', body, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(70000)])
      });
      return controller.signal.aborted ? null : data.execution;
    } catch (e) {
      if (!controller.signal.aborted) setError(e);
      return null;
    } finally {
      if (request.current === controller) { request.current = null; setBusy(''); }
    }
  }
  const leave = () => { remember({ id: null }); setSession(null); setError(null); };
  if (error?.status === 401 || access.error?.status === 401) return <AccessGate navigate={navigate} expired />;
  if (error?.code === 'VERIFICATION_REQUIRED') return <AccessGate navigate={navigate} verification />;
  const ent = access.data || account.entitlements;
  const paid = ent?.features?.interviewPrepAdvanced && error?.code !== 'FEATURE_LOCKED';
  const quota = ent.aiQuota?.shared;
  const exhausted = quota?.exhausted || quota?.remaining === 0;
  return <div className="interview-studio">
    <PageHeading eyebrow="CodeLens / Interview Studio" title="Interview" accent="Studio"
      description={session ? `${session.customRole || label(session.role) || 'Fixed practice'}${session.targetCompany ? ` @ ${session.targetCompany}` : ''} · ${label(session.interviewType || 'technical')} · ${label(session.experienceLevel)} · ${session.durationMinutes} minutes` :
        'Practise personalized technical, behavioral, HR, design, and coding interviews. Return to your report to see what to work on next.'}>
      {session && <Button variant="secondary" icon={ArrowLeft} disabled={!!busy} onClick={leave}>Dashboard</Button>}
    </PageHeading>
    {access.error && <ReadError resource={access} />}
    {error && <div role="alert" className="interview-notice">{message(error)}
      {saved.current.id && <Button variant="ghost" disabled={!!busy} onClick={() => open(saved.current.id)}>Refresh session</Button>}
    </div>}
    {busy && <p className="interview-status" role="status"><Clock size={16} />{busy}…</p>}
    {paid && exhausted && session?.status !== 'completed' && <div className="interview-notice">
      <span>No shared AI interactions remaining.{quota.resetAt && ` Allowance resets ${new Date(quota.resetAt).toLocaleString()}.`}</span>
      <Button variant="ghost" onClick={access.retry}>Check allowance</Button>
    </div>}
    {session?.status === 'completed' ? <InterviewReport session={session} /> : !paid ? <>
      <AccessGate navigate={navigate} />
      <SessionHistory open={open} busy={busy} />
    </> : session ?
      <InterviewRoom key={session.id} session={session} busy={busy} exhausted={exhausted} mutate={mutate} runCode={runCode}
        speechStatus={speechStatus.data} voiceSettings={voiceSettings} onVoiceChange={updateVoice}
        onSpeechUsed={() => setQuotaVersion(n => n + 1)} refresh={() => open(session.id)} /> :
      <div className="interview-grid"><Configuration intent={intent} busy={busy} exhausted={exhausted}
        speechStatus={speechStatus.data} voiceSettings={voiceSettings} onVoiceChange={updateVoice}
        proctorSettings={proctorSettings} onProctorChange={updateProctor}
        onStart={start} onDiscard={() => remember({ intent: null })} />
        <div className="interview-stack"><AiUsageIndicator quota={quota} plan={ent.plan} label="Shared AI" />
          <SessionHistory open={open} busy={busy} /></div></div>}
  </div>;
}

function AccessGate({ navigate, expired, verification }) {
  return <div className="interview-studio"><PageHeading eyebrow="Pro & Pro Max" title="Interview" accent="Studio"
    description="Role-specific interview practice with private, personalized performance reports." />
    <section className="card"><EmptyState icon={LockKeyhole} title={expired ? 'Your session expired' : verification ? 'Verified account required' : 'Premium access required'}
      description={verification ? 'Verify your email before practising or viewing private reports.' : expired ? 'Sign in again to recover your interviews.' : 'An active Pro or Pro Max plan is required to practise. Verified owners keep access to completed reports until their retention date.'}>
      {verification ? <Button onClick={() => navigate('landing')}>Return to sign in</Button> :
      <Button onClick={() => navigate(expired ? 'landing' : 'subscription')}>{expired ? 'Return to sign in' : 'View plans'}</Button>}
    </EmptyState></section></div>;
}

export default function InterviewStudio(props) {
  if (props.account.isGuest) return <AccessGate navigate={props.navigate} />;
  if (!props.account.emailVerified) return <AccessGate navigate={props.navigate} verification />;
  return <PremiumStudio {...props} />;
}

import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, Code2, FileText, Maximize2, Mic, MicOff, Minimize2, Play, RefreshCw, RotateCcw, Send, Square, Volume2, XCircle } from 'lucide-react';
import { api, apiBlob } from '../api.js';
import { Button, Field, ProgressBar } from '../components.jsx';
import { listAudioInputDevices, unlockBrowserAudio, VoiceSessionController } from '../utils/interviewVoice.js';
import { ProctoringController } from '../utils/interviewProctoring.js';
import { MonitoringReportSection, ProctorMonitorStrip } from '../components/InterviewProctoring.jsx';

export const label = value => String(value || '').replaceAll('-', ' ').replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase());
const notes = [
  ['strengths', 'Strengths'], ['weaknesses', 'Areas to improve'],
  ['corrections', 'Corrections'], ['studyRecommendations', 'Study next']
];
const languageNames = { python: 'Python', javascript: 'JavaScript', java: 'Java', cpp: 'C++' };

export function InterviewReport({ session }) {
  if (session.status !== 'completed') return null;
  const report = session.report || session.evaluation;
  const reasonLabel = report?.completionReason === 'time_expired'
    ? 'Closed at time limit'
    : report?.completionReason === 'partial'
      ? 'Partial session'
      : 'Completed';
  return <section className="card interview-report">
    <div className="interview-problem-meta">
      <div>
        <span className="eyebrow">Completed session{report?.interviewType ? ` · ${label(report.interviewType)}` : ''}</span>
        <h2>Performance report</h2>
      </div>
      <div className="interview-btn-row">
        {report?.targetRole && <span className="interview-badge">{report.targetRole}{report.targetCompany ? ` @ ${report.targetCompany}` : ''}</span>}
        {report?.completionReason && <span className="interview-badge">{reasonLabel}</span>}
      </div>
    </div>
    <p className="muted">{new Date(session.completedAt).toLocaleString()} · {label(session.experienceLevel)} level · {label(session.difficulty)} starting difficulty{report?.interviewMode === 'resume' ? ' · Resume-personalized' : ''}</p>
    {session.expiresAt && <p className="muted">Private to your verified account until {new Date(session.expiresAt).toLocaleString()}, including after a downgrade.</p>}
    {report?.score == null ? <p>No evaluated answers. There is no score for this session.</p> : <>
      <div className="interview-score"><strong>{report.score}<small>/100</small></strong>
        <span>{session.report ? `${report.answered}${report.plannedQuestions ? `/${report.plannedQuestions}` : ''} evaluated turns` : `${report.correct} of ${report.total} correct`}</span></div>
      {report.scoreBreakdown && <p className="muted">{report.scoreBreakdown}</p>}
      <div className="interview-metrics">{Object.entries(report.dimensions || {}).map(([dimension, value]) =>
        <div key={dimension}><strong>{label(dimension)}</strong><span>{value}/100</span><ProgressBar value={value} /></div>)}</div>
      {report.coding && <section className="interview-coding-report">
        <div className="interview-coding-head">
          <div><span className="eyebrow">Coding assessment</span><h3>Deterministic tests &amp; code quality</h3></div>
          <div className="interview-score"><strong>{report.coding.testScore}<small>/100</small></strong>
            <span>{report.coding.testsPassed}/{report.coding.testsTotal} private tests · {report.coding.problemsSolved}/{report.coding.problemsAttempted} solved</span></div>
        </div>
        <div className="interview-metrics">{Object.entries(report.coding.dimensions || {}).map(([dimension, value]) =>
          <div key={dimension}><strong>{label(dimension)}</strong><span>{value}/100</span><ProgressBar value={value} /></div>)}</div>
        {report.coding.submissions?.length > 0 && <ul className="interview-submissions">
          {report.coding.submissions.map((sub, idx) => <li key={`${sub.problemId}-${idx}`}>
            <span><strong>{label(sub.problemId)}</strong> · {languageNames[sub.language] || sub.language}</span>
            <span>{sub.executionStatus} ({sub.passedCount}/{sub.totalCount}) · {sub.testScore}/100</span>
          </li>)}
        </ul>}
      </section>}
      {session.report && <div className="interview-notes">{notes.map(([key, title]) => <section key={key}>
        <h3>{title}</h3>{report[key]?.length ? <ul>{report[key].map(note => <li key={note}>{note}</li>)}</ul> :
          <p className="muted">None recorded.</p>}</section>)}</div>}
      {report.resumeUnderstanding && <section className="interview-insight-card">
        <div className="interview-problem-meta">
          <div><span className="eyebrow">Resume assessment</span><h3>Project depth &amp; ownership</h3></div>
          {report.resumeUnderstanding.ownershipScore != null && <span className="interview-badge">Ownership {report.resumeUnderstanding.ownershipScore}/100</span>}
        </div>
        <p>{report.resumeUnderstanding.summary}</p>
        {report.resumeUnderstanding.projectsDiscussed?.length > 0 && <div className="interview-chip-list">
          {report.resumeUnderstanding.projectsDiscussed.map(name => <span key={name} className="interview-chip">{name}</span>)}
        </div>}
      </section>}
      {report.jdGapAnalysis && <section className="interview-insight-card">
        <div className="interview-problem-meta">
          <div><span className="eyebrow">Role alignment</span><h3>Job description skill-gap check</h3></div>
        </div>
        <p>{report.jdGapAnalysis.recommendation}</p>
        <div className="interview-gap-cols">
          <div>
            <strong>Matched skills</strong>
            {report.jdGapAnalysis.matchedSkills?.length ? <div className="interview-chip-list">
              {report.jdGapAnalysis.matchedSkills.map(s => <span key={s} className="interview-chip is-match">{s}</span>)}
            </div> : <p className="muted">None explicitly matched.</p>}
          </div>
          <div>
            <strong>Gaps to close</strong>
            {report.jdGapAnalysis.gapSkills?.length ? <div className="interview-chip-list">
              {report.jdGapAnalysis.gapSkills.map(s => <span key={s} className="interview-chip is-gap">{s}</span>)}
            </div> : <p className="muted">No obvious skill gaps against JD keywords.</p>}
          </div>
        </div>
      </section>}
    </>}
    {report?.questionFeedback?.length > 0 && <section className="interview-question-feedback">
      <h3>Question-level breakdown</h3>
      <ul>{report.questionFeedback.map((item, idx) => <li key={`${item.topic}-${idx}`}>
        <div className="interview-problem-meta">
          <strong>Q{idx + 1} · {item.subType && item.subType !== item.topic ? `${label(item.subType)} · ` : ''}{label(item.topic)} ({label(item.difficulty)})</strong>
          <span className="interview-badge">
            {item.answered ? `${item.kind === 'coding' ? 'Tests + AI' : 'AI Rubric'} · ${item.score}/100` : 'Unanswered'}
          </span>
        </div>
        <p className="muted">{item.prompt}</p>
        {item.dimensions && Object.keys(item.dimensions).length > 0 && <div className="interview-chip-list">
          {Object.entries(item.dimensions).map(([dim, val]) => <span key={dim} className="interview-chip">{label(dim)}: {val}</span>)}
        </div>}
        {item.approachSummary && <small className="muted">Approach: {item.approachSummary}</small>}
        {item.strength && <small><strong>Strength:</strong> {item.strength}</small>}
        {item.weakness && <small><strong>Improve:</strong> {item.weakness}</small>}
        {item.correction && <small><strong>Suggested improvement:</strong> {item.correction}</small>}
        {item.recommendation && <small><strong>Next step:</strong> {item.recommendation}</small>}
      </li>)}</ul>
    </section>}
    {report?.learningResources?.length > 0 && <section className="interview-resources">
      <h3>Recommended CodeLens practice</h3>
      <div className="interview-resources-grid">
        {report.learningResources.map(res => <a key={res.hash} href={`#${res.hash}`} className="interview-resource-link">
          <strong>{res.title}</strong>
          <small className="muted">{res.description}</small>
        </a>)}
      </div>
    </section>}
    {report?.monitoringSummary && <MonitoringReportSection summary={report.monitoringSummary} />}
  </section>;
}

function AnswerForm({ question, busy, exhausted, draft, onDraftChange, submit }) {
  const [choice, setChoice] = useState('');
  const fixed = Array.isArray(question.options);
  const value = fixed ? choice : draft;
  return <form className="interview-answer" onSubmit={e => {
    e.preventDefault();
    if (value.trim()) submit(fixed ? { choiceIndex: Number(value) } : { answer: value.trim() });
  }}>
    {fixed ? <fieldset disabled={!!busy}><legend>Your answer</legend>{question.options.map((text, i) =>
      <label className="interview-choice" key={text}><input type="radio" name="choice" value={i} required
        checked={choice === String(i)} onChange={e => setChoice(e.target.value)} />{text}</label>)}</fieldset> :
      <Field label="Your answer"><textarea rows="7" maxLength={2400} required disabled={!!busy} value={draft}
        onChange={e => onDraftChange(e.target.value)} placeholder="Walk through your reasoning, trade-offs and examples…" /></Field>}
    <div className="interview-actions"><Button busy={busy === 'Submitting answer'} disabled={!!busy || exhausted || !value.trim()} icon={Send}>Submit answer</Button>
      {!fixed && <small className="muted">{draft.length}/2400 · Draft stays in this page</small>}</div>
  </form>;
}

function CodingWorkspace({ question, busy, exhausted, runCode, submit, onEditorPaste }) {
  const problem = question.problem || {};
  const languages = problem.languages || ['python', 'javascript', 'java', 'cpp'];
  const [language, setLanguage] = useState(languages[0]);
  const [drafts, setDrafts] = useState(() => ({ ...(problem.starterCode || {}) }));
  const [runResult, setRunResult] = useState(null);
  const editorId = useId();
  const gutterRef = useRef(null);
  const source = drafts[language] ?? '';
  const lineCount = Math.max(1, source.split('\n').length);

  function updateSource(next) {
    setDrafts(prev => ({ ...prev, [language]: next }));
  }

  function handleKeyDown(e) {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.target;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    updateSource(source.slice(0, start) + '  ' + source.slice(end));
    requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + 2; });
  }

  async function handleRun() {
    if (!source.trim() || !runCode) return;
    const result = await runCode({ questionId: question.id, language, source });
    if (result) setRunResult(result);
  }

  return <div className="interview-coding">
    <div className="interview-problem-brief">
      <div className="interview-problem-meta">
        <h3><Code2 size={17} /> {problem.title}</h3>
        <span className="interview-badge">{label(problem.difficulty || question.difficulty)}</span>
      </div>
      <p>{problem.description}</p>
      {problem.constraints?.length > 0 && <ul className="interview-constraints">
        {problem.constraints.map(c => <li key={c}>{c}</li>)}
      </ul>}
      {problem.examples?.length > 0 && <div className="interview-examples">
        {problem.examples.map((ex, i) => <div key={i} className="interview-example">
          <strong>Example {i + 1}</strong>
          <pre>Input: {ex.input}{'\n'}Output: {ex.output}</pre>
          {ex.explanation && <small className="muted">{ex.explanation}</small>}
        </div>)}
      </div>}
    </div>

    <div className="interview-editor-bar">
      <Field label="Language">
        <select value={language} disabled={!!busy} onChange={e => setLanguage(e.target.value)}>
          {languages.map(lang => <option key={lang} value={lang}>{languageNames[lang] || lang}</option>)}
        </select>
      </Field>
      <small className="muted">{problem.publicTestCount || 0} public tests · {problem.privateTestCount || 0} private tests on submit</small>
    </div>

    <label htmlFor={editorId} className="interview-editor-label">Solution editor ({languageNames[language] || language})</label>
    <div className="interview-editor">
      <div className="interview-editor-gutter" ref={gutterRef} aria-hidden="true">
        {Array.from({ length: lineCount }, (_, i) => <span key={i}>{i + 1}</span>)}
      </div>
      <textarea
        id={editorId}
        rows={14}
        maxLength={30000}
        disabled={!!busy}
        value={source}
        onChange={e => updateSource(e.target.value)}
        onPaste={() => onEditorPaste?.(question.id)}
        onScroll={e => { if (gutterRef.current) gutterRef.current.scrollTop = e.target.scrollTop; }}
        onKeyDown={handleKeyDown}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
      />
    </div>

    <div className="interview-actions">
      <div className="interview-btn-row">
        <Button type="button" variant="secondary" icon={Play} busy={busy === 'Running public tests'} disabled={!!busy || !source.trim()} onClick={handleRun}>
          Run Code
        </Button>
        <Button type="button" icon={Send} busy={busy === 'Submitting solution'} disabled={!!busy || exhausted || !source.trim()}
          onClick={() => submit({ language, source })}>
          Submit Solution
        </Button>
      </div>
      <small className="muted">{source.length}/30000 · Draft stays in this page</small>
    </div>

    {runResult && <section className="interview-test-results" aria-live="polite">
      <div className="interview-problem-meta">
        <strong>Public tests: {runResult.passedCount}/{runResult.totalCount} passed</strong>
        <span className="interview-badge">{runResult.executionStatus}</span>
      </div>
      {runResult.compileError && <pre className="interview-diag">{runResult.compileError}</pre>}
      {runResult.results?.length > 0 && <ul className="interview-test-list">
        {runResult.results.map(r => <li key={r.id} className={r.passed ? 'passed' : 'failed'}>
          <div>{r.passed ? <CheckCircle2 size={15} /> : <XCircle size={15} />} <strong>{r.label}</strong> <span>{r.status}</span></div>
          {!r.passed && <pre>Expected: {r.expectedStdout}{'\n'}Actual: {r.actualStdout || '(empty)'}{r.stderr ? `\nStderr: ${r.stderr}` : ''}</pre>}
        </li>)}
      </ul>}
    </section>}
  </div>;
}

export function InterviewRoom({ session, busy, exhausted, mutate, runCode, speechStatus, voiceSettings, onVoiceChange, onSpeechUsed, refresh }) {
  const [now, setNow] = useState(Date.now);
  const [draft, setDraft] = useState('');
  const [convState, setConvState] = useState('disconnected');
  const [liveCaption, setLiveCaption] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [muted, setMuted] = useState(false);
  const [devices, setDevices] = useState([]);
  const [voiceNotice, setVoiceNotice] = useState('');
  const [autoSubmitSilence, setAutoSubmitSilence] = useState(false);
  const [proctorState, setProctorState] = useState(() => (session.proctoring?.enabled ? 'initializing' : 'disabled'));
  const [proctorDetail, setProctorDetail] = useState({ faceStatus: 'checking', lightingStatus: 'unknown', faceCount: 0 });
  const [proctorWarning, setProctorWarning] = useState(null);
  const [proctorPaused, setProctorPaused] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const roomRef = useRef(null);
  const proctorRef = useRef(null);
  const proctorVideoRef = useRef(null);

  const deadline = Date.parse(session.deadline);
  const fixed = session.mode !== 'adaptive';
  const answered = fixed ? session.answeredQuestionIds.length : session.answered;
  const question = fixed ? session.questions.find(q => !session.answeredQuestionIds.includes(q.id)) : session.question;
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const ready = !seconds || session.state === 'ready_to_complete' || (fixed && !question);
  const isCoding = question?.kind === 'coding';
  const speechReady = Boolean(speechStatus?.configured && !fixed);
  const voiceActive = Boolean(speechReady && voiceSettings?.enabled && !ready && session.status === 'in_progress');
  const proctoringActive = Boolean(!fixed && session.proctoring?.enabled && !ready && session.status === 'in_progress');
  const controllerRef = useRef(null);
  const spokenIdRef = useRef(null);
  const questionIdRef = useRef(question?.id || null);
  questionIdRef.current = question?.id || null;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const autoSubmitRef = useRef(null);
  autoSubmitRef.current = () => {
    if (!autoSubmitSilence || !question || isCoding || busy || exhausted) return;
    const trimmed = draftRef.current.trim();
    if (!trimmed) return;
    mutate('Submitting answer', 'answers', 'PUT', { questionId: question.id, answer: trimmed });
  };

  useEffect(() => {
    setDraft('');
    setLiveCaption('');
    controllerRef.current?.resetTurnVad();
  }, [question?.id]);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);

  useEffect(() => {
    const onFsChange = () => setFullscreen(Boolean(document.fullscreenElement));
    const onKey = e => {
      if (e.key === 'Escape' && fullscreen && !document.fullscreenElement) setFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKey);
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen || typeof document === 'undefined') return undefined;
    document.body.classList.add('interview-room-fs');
    return () => { document.body.classList.remove('interview-room-fs'); };
  }, [fullscreen]);

  useEffect(() => () => {
    if (typeof document !== 'undefined') {
      document.body.classList.remove('interview-room-fs');
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  async function toggleFullscreen() {
    proctorRef.current?.setSuspendedBrowserSignals(false);
    if (fullscreen) {
      setFullscreen(false);
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    } else {
      setFullscreen(true);
      await roomRef.current?.requestFullscreen?.().catch(() => {});
    }
  }

  useEffect(() => {
    if (!proctoringActive) {
      if (proctorRef.current) {
        proctorRef.current.stopAndFlush();
        proctorRef.current = null;
      }
      return;
    }

    const ctrl = new ProctoringController({
      getQuestionId: () => questionIdRef.current,
      onState: setProctorState,
      onStatusDetail: setProctorDetail,
      onWarning: w => setProctorWarning(w),
      onFlush: (payload, idempotencyKey) => api(`/interviews/${session.id}/proctoring/events`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: payload
      })
    });
    proctorRef.current = ctrl;
    if (proctorVideoRef.current) ctrl.attachVideoElement(proctorVideoRef.current);
    ctrl.start();

    return () => {
      ctrl.dispose({ flushRemaining: false });
      if (proctorRef.current === ctrl) proctorRef.current = null;
    };
  }, [proctoringActive, session.id]);

  useEffect(() => {
    if (!proctorWarning) return;
    const t = setTimeout(() => setProctorWarning(null), 6000);
    return () => clearTimeout(t);
  }, [proctorWarning]);

  useEffect(() => {
    if (proctorVideoRef.current && proctorRef.current && !proctorPaused) {
      proctorRef.current.attachVideoElement(proctorVideoRef.current);
    }
  }, [proctorPaused, proctorState]);

  useEffect(() => {
    if (!voiceActive) {
      spokenIdRef.current = null;
      if (controllerRef.current) {
        controllerRef.current.dispose(session.status === 'completed' ? 'completed' : 'disconnected');
        controllerRef.current = null;
      }
      setLiveCaption('');
      setMicLevel(0);
      return;
    }

    const ctrl = new VoiceSessionController({
      fetchToken: () => api(`/interviews/${session.id}/speech/token`, { method: 'POST', body: {} }).then(data => {
        onSpeechUsed?.();
        return data;
      }),
      onState: setConvState,
      onCaption: setLiveCaption,
      onTranscript: chunk => setDraft(prev => (prev ? `${prev.trimEnd()} ${chunk}` : chunk).slice(0, 2400)),
      onLevel: setMicLevel,
      onSilence: () => autoSubmitRef.current?.(),
      onError: msg => {
        setVoiceNotice(msg);
        onVoiceChange?.({ enabled: false });
      }
    });
    controllerRef.current = ctrl;
    setVoiceNotice('');
    proctorRef.current?.setSuspendedBrowserSignals(true);
    ctrl.connect({ deviceId: voiceSettings.deviceId || '' }).then(ok => {
      proctorRef.current?.setSuspendedBrowserSignals(false);
      if (ok) listAudioInputDevices().then(setDevices).catch(() => {});
    }).catch(() => {
      proctorRef.current?.setSuspendedBrowserSignals(false);
    });

    return () => {
      ctrl.dispose(session.status === 'completed' ? 'completed' : 'disconnected');
      if (controllerRef.current === ctrl) controllerRef.current = null;
    };
  }, [voiceActive, session.id, voiceSettings?.deviceId]);

  async function speakQuestion(questionId) {
    const ctrl = controllerRef.current;
    if (!ctrl || !questionId || !speechReady) return;
    try {
      await ctrl.playAudioBlob(signal => apiBlob(`/interviews/${session.id}/speech/tts`, {
        method: 'POST',
        body: { questionId, voiceId: voiceSettings?.voiceId },
        signal
      }).then(res => {
        onSpeechUsed?.();
        return res;
      }));
    } catch (e) {
      if (e.name !== 'AbortError') setVoiceNotice(e.message || 'Audio playback unavailable; read the prompt on screen.');
    }
  }

  useEffect(() => {
    if (!voiceActive || !question?.id || spokenIdRef.current === question.id) return;
    spokenIdRef.current = question.id;
    speakQuestion(question.id);
  }, [voiceActive, question?.id]);

  const effectiveState = session.status === 'completed'
    ? 'completed'
    : busy && voiceActive
      ? 'processing'
      : convState;

  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return <section ref={roomRef} className={`card interview-room${proctoringActive ? ' is-proctored' : ''}${fullscreen ? ' is-fullscreen' : ''}`}>
    <div className="interview-room-shell">
      <div className="interview-room-head"><div><span className="eyebrow">Interview room</span><p>{answered} {answered === 1 ? 'answer' : 'answers'} submitted</p></div>
        <div className="interview-btn-row">
          <Button type="button" variant="ghost" icon={fullscreen ? Minimize2 : Maximize2} onClick={toggleFullscreen}>
            {fullscreen ? 'Exit fullscreen' : 'Fullscreen mode'}
          </Button>
          <div className="interview-clock" role="timer" aria-label="Time remaining"><Clock size={17} />{clock}</div>
        </div>
      </div>
      <progress className="interview-timebar" aria-label="Session time elapsed" max={session.durationMinutes * 60}
        value={Math.max(0, session.durationMinutes * 60 - seconds)} />
      <div className={`interview-room-body${proctoringActive ? ' has-proctor' : ''}`}>
      <div className="interview-room-main">
        {speechReady && !ready && session.status === 'in_progress' && <div className="interview-voice-bar">
      <div className="interview-problem-meta">
        <div className="interview-btn-row">
          <Button type="button" variant="secondary" icon={voiceSettings?.enabled ? MicOff : Mic} disabled={!!busy}
            onClick={() => {
              const next = !voiceSettings?.enabled;
              if (next) unlockBrowserAudio();
              setVoiceNotice('');
              onVoiceChange?.({ enabled: next, consentAccepted: next });
            }}>
            {voiceSettings?.enabled ? 'Switch to text mode' : 'Enable voice mode'}
          </Button>
          {voiceSettings?.enabled && <span className={`interview-voice-state state-${effectiveState}`} role="status">{label(effectiveState)}</span>}
        </div>
        {voiceSettings?.enabled && <div className="interview-btn-row">
          <select aria-label="Interviewer voice" value={voiceSettings.voiceId} disabled={!!busy}
            onChange={e => onVoiceChange?.({ voiceId: e.target.value })}>
            {(speechStatus?.voices || []).map(v => <option key={v.id} value={v.id}>{v.name} ({label(v.gender)})</option>)}
          </select>
          {devices.length > 0 && <select aria-label="Microphone device" value={voiceSettings.deviceId || ''} disabled={!!busy}
            onChange={e => onVoiceChange?.({ deviceId: e.target.value })}>
            <option value="">Default microphone</option>
            {devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
          </select>}
        </div>}
      </div>
      {voiceSettings?.enabled && <div className="interview-voice-controls">
        {question && <Button type="button" variant="ghost" icon={Volume2} disabled={!!busy} onClick={() => { unlockBrowserAudio(); setVoiceNotice(''); speakQuestion(question.id); }}>Replay question</Button>}
        {effectiveState === 'speaking' && <Button type="button" variant="secondary" icon={Square}
          onClick={() => controllerRef.current?.cancelPlayback({ resumeListening: true })}>Interrupt &amp; speak</Button>}
        <Button type="button" variant="ghost" icon={muted ? Mic : MicOff}
          onClick={() => { const next = !muted; setMuted(next); controllerRef.current?.setMuted(next); }}>
          {muted ? 'Unmute mic' : 'Mute mic'}
        </Button>
        {effectiveState === 'disconnected' && <Button type="button" variant="ghost" icon={RotateCcw}
          onClick={() => controllerRef.current?.connect({ deviceId: voiceSettings.deviceId || '' })}>Reconnect voice</Button>}
        {!isCoding && <label className="interview-toggle"><input type="checkbox" checked={autoSubmitSilence}
          onChange={e => setAutoSubmitSilence(e.target.checked)} />Auto-send on silence</label>}
        <div className="interview-vad" aria-label="Microphone activity level"><span style={{ width: `${micLevel}%` }} /></div>
      </div>}
      {!voiceSettings?.enabled && <small className="muted">Voice mode streams microphone audio only while listening and never saves raw audio.</small>}
      {liveCaption && <p className="interview-caption" role="status"><strong>Live caption:</strong> {liveCaption}</p>}
      {voiceNotice && <p className="interview-notice" role="alert">{voiceNotice}</p>}
    </div>}
    {ready ? <>
      <h2>{!seconds ? 'Time is up' : 'Ready to finish'}</h2>
      <p>Complete the interview to view the report for your submitted answers.</p>
      <Button disabled={!!busy} busy={busy === 'Completing interview'} icon={FileText} onClick={async () => {
        await proctorRef.current?.stopAndFlush().catch(() => {});
        mutate('Completing interview', 'complete', 'POST', {});
      }}>Finish and view report</Button>
    </> : question ? <>
      <span className="eyebrow">
        {question.subType ? `${label(question.subType)} · ` : ''}{label(question.topic)} / {isCoding ? 'Coding challenge' : `Question ${answered + 1}`}
        {question.targetProject ? ` · Project: ${question.targetProject}` : ''}
      </span>
      {!isCoding && <h2>{question.prompt}</h2>}
      {isCoding
        ? <CodingWorkspace key={question.id} question={question} busy={busy} exhausted={exhausted} runCode={runCode}
            onEditorPaste={qid => proctorRef.current?.recordEditorPaste(qid)}
            submit={body => mutate('Submitting solution', 'code/submit', 'PUT', { questionId: question.id, ...body })} />
        : <AnswerForm key={question.id} question={question} busy={busy} exhausted={!fixed && exhausted} draft={draft} onDraftChange={setDraft}
            submit={body => mutate('Submitting answer', 'answers', 'PUT', { questionId: question.id, ...body })} />}
    </> : <>
      <h2>{answered ? 'Answer received' : 'Ready to begin'}</h2><p>Your next question advances the adaptive session.</p>
      <Button icon={ArrowRight} disabled={!!busy || exhausted} busy={busy === 'Preparing question'}
        onClick={() => mutate('Preparing question', 'next', 'POST', { afterQuestionId: session.lastQuestionId })}>Get next question</Button>
    </>}
        <div className="interview-room-footer"><small>Submitted progress is saved to your account.</small>
          <Button variant="ghost" icon={RefreshCw} disabled={!!busy} onClick={refresh}>Sync room</Button></div>
      </div>
      {proctoringActive && <ProctorMonitorStrip
        state={proctorState}
        detail={proctorDetail}
        warning={proctorWarning}
        paused={proctorPaused}
        fullscreen={fullscreen}
        videoRef={proctorVideoRef}
        onToggleFullscreen={toggleFullscreen}
        onTogglePause={() => {
          const next = !proctorPaused;
          setProctorPaused(next);
          proctorRef.current?.setCameraPaused(next);
        }}
      />}
      </div>
    </div>
  </section>;
}

import React, { useEffect, useState } from 'react';
import { Flame, Zap, Check, BrainCircuit, ArrowUpRight, Smile, Sparkles, Mountain, PenLine, ArrowRight, CalendarDays } from 'lucide-react';
import { Button, EmptyState, Field, Modal, PageHeading, ProgressBar } from '../components.jsx';
import { getEditorSettings } from '../utils/editorSettings.js';

const REFLECTION_DRAFT_KEY = 'codelens_reflection_draft';

export function weekDates() {
  const now = new Date(); const monday = new Date(now.toISOString().slice(0, 10) + 'T12:00:00Z');
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return Array.from({ length: 7 }, (_, i) => { const day = new Date(monday); day.setUTCDate(day.getUTCDate() + i); return day.toISOString().slice(0, 10); });
}

export default function Checkin({ account, mutate, notify, navigate, editorSettings }) {
  const [open, setOpen] = useState(false);
  const dates = weekDates(); const today = new Date().toISOString().slice(0, 10);
  const checked = account.checkins.some(c => c.date === today);
  const weekCount = dates.filter(date => account.checkins.some(c => c.date === date)).length;
  return <><PageHeading eyebrow="DAILY RHYTHM" title="Show up." accent="Stack wins." description="A two-minute check-in keeps your learning loop honest and your streak warm."><div className="heading-streak"><span className="icon-tile amber"><Flame size={32} fill="currentColor" /></span><div><strong>{account.streak}</strong><span>day streak</span></div></div></PageHeading>
    <div className="checkin-grid"><section className="card weekly-card"><div className="card-heading"><span className="eyebrow">THIS WEEK</span><span className="xp-pill"><Zap size={17} fill="currentColor" />+{weekCount * 10} XP</span></div><h2>Small sessions, real momentum.</h2><p className="card-description">{weekCount === 7 ? 'A perfect week. You showed up for yourself.' : weekCount ? `You are ${7 - weekCount} check-in${7 - weekCount === 1 ? '' : 's'} away from a perfect week.` : 'Your first small win is the start of something good.'}</p><div className="week-days">{dates.map((date, i) => { const done = account.checkins.some(c => c.date === date); return <div className={`week-day ${date === today ? 'is-today' : ''}`} key={date}><span>{['M', 'T', 'W', 'T', 'F', 'S', 'S'][i]}</span><div className={`day-square ${done ? 'done' : ''}`} title={`${date}${done ? ' — checked in' : ''}`}>{done ? <Check size={23} /> : date === today ? <span className="today-marker" /> : null}</div><span>{done ? '+10' : date === today ? 'today' : '—'}</span></div>; })}</div><div className="weekly-divider" /><div className="checkin-claim"><div><h3>{checked ? 'You showed up. That counts.' : 'What did you move forward today?'}</h3><p>{checked ? 'Your reflection is saved. Come back tomorrow for your next win.' : 'Log your learning moment and earn today’s XP.'}</p></div><Button icon={checked ? Check : Flame} disabled={checked} onClick={() => setOpen(true)}>{checked ? 'Checked in' : 'Claim +10 XP'}</Button></div></section><aside className="card reflection-card"><span className="icon-tile lilac"><BrainCircuit size={28} /></span><div className="eyebrow">REFLECTION PROMPT</div><h2>What surprised you<br />while coding today?</h2><p>One sentence is enough. The goal is to notice your own thinking.</p><button className="text-link" onClick={() => checked ? document.getElementById('reflection-history')?.scrollIntoView({ behavior: 'smooth' }) : setOpen(true)}>{checked ? 'Read your reflections' : 'Write a reflection'}<ArrowUpRight size={17} /></button><div className="reflection-decoration">“</div></aside></div>
    <div className="checkin-bottom-grid"><section className="card reflection-history" id="reflection-history"><div className="card-heading"><div><span className="eyebrow">YOUR LEARNING LOG</span><h2>Little moments. Worth keeping.</h2></div><span className="count-badge">{account.checkins.length} entries</span></div>{account.checkins.length ? <div className="history-list">{account.checkins.slice(0, 12).map(c => <article key={c.id}><div className={`icon-tile ${c.mood === 'inspired' ? 'lilac' : c.mood === 'challenged' ? 'amber' : 'mint'}`}>{c.mood === 'inspired' ? <Sparkles size={19} /> : c.mood === 'challenged' ? <Mountain size={19} /> : <Smile size={19} />}</div><div><div className="history-meta"><strong>{new Date(c.date + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</strong><span>{c.mood}</span></div><p>{c.reflection}</p></div><span className="history-xp">+10 XP</span></article>)}</div> : <EmptyState icon={PenLine} title="Your story starts today." description="Your reflections will live here. No perfect sentences needed."><Button variant="secondary" onClick={() => setOpen(true)}>Write the first one</Button></EmptyState>}</section><section className="habit-card"><span className="eyebrow">A GENTLE REMINDER</span><h2>Consistency isn’t<br />doing everything.<br /><span>It’s doing a little.</span></h2><p>Read one function. Fix one typo. Ask one question. It all counts.</p><ProgressBar value={weekCount / 7 * 100} /><span className="habit-progress">{weekCount} of 7 days this week</span><button className="text-link" onClick={() => navigate('workspace')}>Back to your workspace<ArrowRight size={17} /></button></section></div>
    {open && <CheckinModal autoSave={editorSettings?.autoSave ?? getEditorSettings().autoSave} mutate={mutate} onClose={() => setOpen(false)} />}
  </>;
}

function readReflectionDraft() {
  try {
    const raw = localStorage.getItem(REFLECTION_DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function CheckinModal({ autoSave, mutate, onClose }) {
  const initialDraft = autoSave ? readReflectionDraft() : null;
  const [reflection, setReflection] = useState(() => initialDraft?.reflection || '');
  const [mood, setMood] = useState(() => initialDraft?.mood || 'steady');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');

  useEffect(() => {
    if (!autoSave) return;
    try {
      if (reflection.trim()) {
        localStorage.setItem(REFLECTION_DRAFT_KEY, JSON.stringify({ reflection, mood }));
      } else {
        localStorage.removeItem(REFLECTION_DRAFT_KEY);
      }
    } catch { /* ignore storage quota errors */ }
  }, [reflection, mood, autoSave]);

  const submit = async e => {
    e.preventDefault(); setBusy(true);
    try {
      await mutate('/checkins', { reflection, mood }, 'POST', '+10 XP. A small win, officially yours.');
      try { localStorage.removeItem(REFLECTION_DRAFT_KEY); } catch { /* ignore */ }
      onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return <Modal title="One small win, in your words." subtitle="What did you learn, fix, or figure out today?" onClose={onClose}><form onSubmit={submit}><Field label="Your learning moment"><textarea rows={5} value={reflection} onChange={e => setReflection(e.target.value)} maxLength={1500} required placeholder="Today I finally understood why…" /></Field><div className="field"><span>How did it feel?</span><div className="mood-options">{[{ id: 'steady', label: 'Steady', icon: Smile }, { id: 'inspired', label: 'Inspired', icon: Sparkles }, { id: 'challenged', label: 'Challenged', icon: Mountain }].map(m => <button type="button" key={m.id} aria-pressed={mood === m.id} className={mood === m.id ? 'selected' : ''} onClick={() => setMood(m.id)}><m.icon size={18} />{m.label}</button>)}</div></div>{error && <p className="form-error" role="alert">{error}</p>}<p className="fine-print"><CalendarDays size={14} />One check-in per UTC day. Each little win earns +10 XP.</p><div className="modal-actions"><Button variant="ghost" type="button" onClick={onClose}>Cancel</Button><Button icon={Flame} type="submit" busy={busy}>Save & claim +10 XP</Button></div></form></Modal>;
}

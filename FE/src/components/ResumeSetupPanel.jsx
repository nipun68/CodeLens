import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileText, PencilLine, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { api, apiUpload } from '../api.js';
import { Button, Field } from '../components.jsx';

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXT = /\.(pdf|docx)$/i;

function skillsToText(skills) {
  return (skills || []).map(s => s?.name).filter(Boolean).join(', ');
}

function parseSkillsText(text, prevSkills = []) {
  const prevByName = new Map((prevSkills || []).map(s => [String(s?.name || '').toLowerCase(), s]));
  return String(text || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 25)
    .map(name => prevByName.get(name.toLowerCase()) || {
      name: name.slice(0, 50),
      category: 'candidate_edited',
      sourceEvidence: 'Candidate edited preview',
      inferred: false
    });
}

export default function ResumeSetupPanel({ profile, onProfileChange, limits, disabled }) {
  const maxBytes = limits?.maxBytes || DEFAULT_MAX_BYTES;
  const maxPages = limits?.maxPages || 12;
  const [consent, setConsent] = useState(Boolean(profile?.id));
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);

  const structured = profile?.profile || {};
  const [headline, setHeadline] = useState(structured.headline || '');
  const [skillsText, setSkillsText] = useState(skillsToText(structured.skills));
  const [projects, setProjects] = useState(structured.projects || []);

  useEffect(() => {
    const next = profile?.profile || {};
    setHeadline(next.headline || '');
    setSkillsText(skillsToText(next.skills));
    setProjects(Array.isArray(next.projects) ? next.projects : []);
    if (profile?.id) setConsent(true);
  }, [profile]);

  async function handleFileSelect(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError('');
    setNotice('');
    if (!consent) {
      setError('Confirm the resume processing consent box before uploading.');
      return;
    }
    if (!ALLOWED_EXT.test(file.name)) {
      setError('Upload a PDF (.pdf) or Word (.docx) document.');
      return;
    }
    if (file.size === 0 || file.size > maxBytes) {
      setError(`Resume must be under ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      return;
    }
    setBusy('Analyzing resume');
    try {
      const data = await apiUpload('/interviews/resume/upload', file, { 'X-Resume-Consent': 'true' });
      onProfileChange(data.profile);
      setEditing(false);
      setNotice(data.deduplicated
        ? 'Reused matching resume analysis without spending another AI interaction.'
        : 'Resume parsed and structured. Review details below before starting.');
    } catch (e) {
      setError(e.message || 'Could not process resume file.');
    } finally {
      setBusy('');
    }
  }

  async function handleSaveEdits() {
    if (!profile?.id) return;
    setError('');
    setNotice('');
    setBusy('Saving edits');
    try {
      const nextSkills = parseSkillsText(skillsText, structured.skills);
      const nextProjects = projects
        .filter(p => String(p?.title || '').trim())
        .slice(0, 8)
        .map(p => ({
          title: String(p.title || '').trim().slice(0, 90),
          stack: Array.isArray(p.stack)
            ? p.stack
            : String(p.stack || '').split(',').map(t => t.trim()).filter(Boolean).slice(0, 8),
          summary: String(p.summary || '').trim().slice(0, 180),
          contribution: String(p.contribution || '').trim().slice(0, 180),
          outcome: String(p.outcome || '').trim().slice(0, 140),
          sourceEvidence: p.sourceEvidence || 'Candidate edited preview',
          inferred: false,
        }));
      const data = await api(`/interviews/resume/${encodeURIComponent(profile.id)}`, {
        method: 'PATCH',
        body: {
          headline: headline.trim().slice(0, 160),
          skills: nextSkills,
          projects: nextProjects,
        },
      });
      onProfileChange(data.profile);
      setEditing(false);
      setNotice('Updated your resume profile for this interview.');
    } catch (e) {
      setError(e.message || 'Could not update resume profile.');
    } finally {
      setBusy('');
    }
  }

  async function handleDelete() {
    if (!profile?.id) return;
    setError('');
    setNotice('');
    setBusy('Deleting resume');
    try {
      await api(`/interviews/resume/${encodeURIComponent(profile.id)}`, { method: 'DELETE' });
      onProfileChange(null);
      setEditing(false);
      setNotice('Structured resume profile deleted from your account.');
    } catch (e) {
      setError(e.message || 'Could not delete resume profile.');
    } finally {
      setBusy('');
    }
  }

  return <section className="interview-resume-panel" aria-label="Resume upload and preview">
    <div className="interview-problem-meta">
      <span className="interview-proctor-title"><FileText size={16} /> Resume profile</span>
      <span className="interview-badge">PDF / DOCX · up to {Math.round(maxBytes / (1024 * 1024))} MB · {maxPages} pages</span>
    </div>

    <label className="interview-toggle">
      <input type="checkbox" checked={consent} disabled={disabled || !!busy}
        onChange={e => setConsent(e.target.checked)} />
      <span>I consent to extract structured skills and projects for interview personalization. Contact info and links are redacted before AI analysis, and uploaded files are deleted immediately.</span>
    </label>

    <div className="interview-btn-row">
      <label className={`btn btn-secondary interview-upload-btn${(!consent || disabled || !!busy) ? ' is-disabled' : ''}`}>
        <Upload size={15} />
        <span>{busy === 'Analyzing resume' ? 'Analyzing resume…' : profile ? 'Upload replacement PDF / DOCX' : 'Upload PDF / DOCX resume'}</span>
        <input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          disabled={!consent || disabled || !!busy} onChange={handleFileSelect} />
      </label>
      {profile && <>
        <Button type="button" variant="ghost" icon={PencilLine} disabled={disabled || !!busy}
          onClick={() => setEditing(e => !e)}>
          {editing ? 'Cancel edit' : 'Edit parsed details'}
        </Button>
        <Button type="button" variant="ghost" icon={Trash2} disabled={disabled || !!busy} busy={busy === 'Deleting resume'}
          onClick={handleDelete}>
          Delete resume data
        </Button>
      </>}
    </div>

    {notice && <p className="interview-resume-notice" role="status"><CheckCircle2 size={15} /> {notice}</p>}
    {error && <p className="interview-notice" role="alert">{error}</p>}

    {profile && !editing && <div className="interview-resume-preview">
      <div className="interview-problem-meta">
        <strong>{profile.fileName}</strong>
        <small className="muted">
          <ShieldCheck size={13} /> {profile.editedByUser ? 'Edited by you' : 'Structured from upload'}
          {profile.expiresAt && ` · Expires ${new Date(profile.expiresAt).toLocaleDateString()}`}
        </small>
      </div>
      {structured.headline && <p className="interview-resume-headline">{structured.headline}</p>}
      {(structured.levelSignal || structured.yearsEstimate != null) && <small className="muted">
        Detected signal: {structured.levelSignal || 'intermediate'}{structured.yearsEstimate ? ` · ~${structured.yearsEstimate} yrs experience` : ''}
      </small>}
      {structured.skills?.length > 0 && <div className="interview-chip-list" aria-label="Extracted skills">
        {structured.skills.slice(0, 14).map((s, idx) => <span key={`${s.name}-${idx}`} className="interview-chip">
          {s.name}{s.inferred ? ' (inferred)' : ''}
        </span>)}
      </div>}
      {structured.projects?.length > 0 && <ul className="interview-resume-projects">
        {structured.projects.slice(0, 4).map((proj, idx) => <li key={`${proj.title}-${idx}`}>
          <div className="interview-problem-meta">
            <strong>{proj.title}</strong>
            {proj.inferred && <span className="interview-badge">Inferred</span>}
          </div>
          {proj.summary && <p>{proj.summary}</p>}
          {proj.contribution && <small><strong>Contribution:</strong> {proj.contribution}</small>}
          {proj.stack?.length > 0 && <small className="muted">Stack: {proj.stack.join(', ')}</small>}
          {proj.sourceEvidence && <small className="muted">Evidence: “{proj.sourceEvidence}”</small>}
        </li>)}
      </ul>}
      {structured.experience?.length > 0 && <small className="muted">
        Experience: {structured.experience.slice(0, 2).map(ex => [ex.roleTitle, ex.domain, ex.duration].filter(Boolean).join(' · ')).join(' | ')}
      </small>}
      {structured.education?.length > 0 && <small className="muted">
        Education: {structured.education.slice(0, 2).map(e => [e.degree, e.field, e.yearOrStatus].filter(Boolean).join(' · ')).join(' | ')}
      </small>}
    </div>}

    {profile && editing && <div className="interview-resume-editor">
      <Field label="Candidate headline">
        <input type="text" maxLength={160} value={headline} onChange={e => setHeadline(e.target.value)} />
      </Field>
      <Field label="Skills (comma-separated)">
        <textarea rows="2" maxLength={800} value={skillsText} onChange={e => setSkillsText(e.target.value)}
          placeholder="Node.js, PostgreSQL, React, Docker" />
      </Field>
      {projects.length > 0 && <div className="interview-resume-projects-edit">
        <strong>Projects</strong>
        {projects.slice(0, 4).map((proj, idx) => <div key={idx} className="interview-resume-project-row">
          <input type="text" aria-label={`Project ${idx + 1} title`} value={proj.title || ''} placeholder="Project title"
            onChange={e => setProjects(list => list.map((item, i) => i === idx ? { ...item, title: e.target.value } : item))} />
          <input type="text" aria-label={`Project ${idx + 1} stack`}
            value={Array.isArray(proj.stack) ? proj.stack.join(', ') : (proj.stack || '')}
            placeholder="Tech stack (comma-separated)"
            onChange={e => setProjects(list => list.map((item, i) => i === idx ? { ...item, stack: e.target.value } : item))} />
          <textarea rows="2" aria-label={`Project ${idx + 1} contribution`} value={proj.contribution || proj.summary || ''} placeholder="Your concrete contribution and outcome"
            onChange={e => setProjects(list => list.map((item, i) => i === idx ? { ...item, contribution: e.target.value } : item))} />
        </div>)}
      </div>}
      <div className="interview-btn-row">
        <Button type="button" busy={busy === 'Saving edits'} disabled={!!busy} onClick={handleSaveEdits}>Save resume edits</Button>
        <Button type="button" variant="ghost" disabled={!!busy} onClick={() => setEditing(false)}>Cancel</Button>
      </div>
    </div>}
  </section>;
}

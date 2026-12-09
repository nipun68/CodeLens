import React, { useEffect, useState } from 'react';
import { Briefcase, CheckCircle2, Circle, Target, AlertTriangle, Sparkles, LockKeyhole, ArrowRight, Layers } from 'lucide-react';
import { api } from '../api.js';
import { Button, PageHeading, ProgressBar } from '../components.jsx';

const ASSESSMENT_TOPICS = [
  'Arrays & Strings',
  'Hash Maps & Sets',
  'Stacks & Queues',
  'Trees & Graphs',
  'System & API Design'
];

export default function CareerGoal({ account, notify, navigate }) {
  const [goal, setGoal] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selectedRole, setSelectedRole] = useState('software-engineer-intern');
  const [customTitle, setCustomTitle] = useState('');
  const [level, setLevel] = useState('beginner');
  const [scores, setScores] = useState({
    'Arrays & Strings': 60,
    'Hash Maps & Sets': 55,
    'Stacks & Queues': 50,
    'Trees & Graphs': 40,
    'System & API Design': 50
  });

  const isPro = Boolean(account.entitlements?.features?.interviewPrepAdvanced);

  const loadGoal = async () => {
    setLoading(true);
    try {
      const data = await api('/ai/career-goal');
      setGoal(data.goal);
      setSelectedRole(data.goal.targetRole || 'software-engineer-intern');
      setCustomTitle(data.goal.customRoleTitle || '');
      setLevel(data.goal.experienceLevel || 'beginner');
      if (data.goal.skillAssessment?.scores && Object.keys(data.goal.skillAssessment.scores).length > 0) {
        setScores(prev => ({ ...prev, ...data.goal.skillAssessment.scores }));
      }
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadGoal(); }, []);

  const saveSelection = async (nextRole, nextLevel, nextCustomTitle, message = 'Career goal roadmap updated.') => {
    setSaving(true);
    try {
      const data = await api('/ai/career-goal', {
        method: 'PUT',
        body: { targetRole: nextRole, customRoleTitle: nextCustomTitle, experienceLevel: nextLevel }
      });
      setGoal(data.goal);
      if (message) notify(message);
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRole = async (e) => {
    e.preventDefault();
    await saveSelection(selectedRole, level, customTitle);
  };

  const handleRoleChange = (nextRole) => {
    setSelectedRole(nextRole);
    if (nextRole !== 'custom') {
      saveSelection(nextRole, level, '', 'Career goal roadmap updated.');
    }
  };

  const handleLevelChange = (nextLevel) => {
    setLevel(nextLevel);
    const label = nextLevel.charAt(0).toUpperCase() + nextLevel.slice(1);
    saveSelection(selectedRole, nextLevel, customTitle, `Roadmap adapted for ${label} level.`);
  };

  const handleAssessment = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const data = await api('/ai/career-goal/assess', {
        method: 'POST',
        body: { scores }
      });
      setGoal(data.goal);
      notify('Skill assessment saved. Weak topics prioritized.');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (id, kind) => {
    try {
      const data = await api(`/ai/career-goal/toggle/${encodeURIComponent(id)}`, {
        method: 'POST',
        body: { kind }
      });
      setGoal(data.goal);
    } catch (e) {
      notify(e.message, 'error');
    }
  };

  if (loading && !goal) {
    return <div className="card"><p>Loading Career Goal Mode…</p></div>;
  }

  const completedMods = (goal?.roadmapModules || []).filter(m => m.completed).length;
  const totalMods = Math.max(1, (goal?.roadmapModules || []).length);
  const progressPct = Math.round((completedMods / totalMods) * 100);

  return (
    <>
      <PageHeading
        eyebrow="CAREER GOAL MODE"
        title="Target your"
        accent="next role."
        description="Structured topic roadmaps, skill assessments, DSA focus, weekly objectives, and project recommendations."
      >
        <Button variant="secondary" icon={Sparkles} onClick={() => navigate('mentor')}>Ask AI Mentor</Button>
      </PageHeading>

      <div className="career-disclaimer">
        <AlertTriangle size={16} />
        <span>{goal?.disclaimer}</span>
      </div>

      <div className="career-grid">
        <section className="card career-card">
          <div className="card-heading">
            <span className="eyebrow">TARGET ROLE &amp; LEVEL</span>
            <Briefcase size={18} />
          </div>
          <form onSubmit={handleSaveRole} className="career-form">
            <label className="field">
              <span>Target career goal</span>
              <select value={selectedRole} onChange={e => handleRoleChange(e.target.value)} disabled={saving}>
                {(goal?.catalog || []).map(item => (
                  <option key={item.id} value={item.id}>{item.title}</option>
                ))}
              </select>
            </label>

            {selectedRole === 'custom' && (
              <label className="field">
                <span>Custom role title</span>
                <input
                  value={customTitle}
                  onChange={e => setCustomTitle(e.target.value)}
                  placeholder="e.g., Distributed Systems Engineer"
                  maxLength={80}
                  required
                />
              </label>
            )}

            <label className="field">
              <span>Current level</span>
              <select value={level} onChange={e => handleLevelChange(e.target.value)} disabled={saving}>
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </label>

            <Button type="submit" busy={saving}>Update roadmap</Button>
          </form>

          <div className="career-progress-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong>{goal?.roleTitle}</strong>
                {goal?.levelLabel && <span className="career-tag">{goal.levelLabel}</span>}
              </div>
              <span>{progressPct}%</span>
            </div>
            <ProgressBar value={progressPct} />
            <p className="muted" style={{ fontSize: '0.86rem', marginTop: 8 }}>{goal?.roleSummary}</p>
          </div>
        </section>

        <section className="card career-card">
          <div className="card-heading">
            <span className="eyebrow">SKILL ASSESSMENT &amp; WEAK TOPICS</span>
            <Target size={18} />
          </div>
          <form onSubmit={handleAssessment} className="career-assess-list">
            {ASSESSMENT_TOPICS.map(topic => (
              <div key={topic} className="career-assess-row">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem' }}>
                  <span>{topic}</span>
                  <strong>{scores[topic] ?? 50}%</strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={scores[topic] ?? 50}
                  onChange={e => setScores(prev => ({ ...prev, [topic]: Number(e.target.value) }))}
                  aria-label={`${topic} confidence score`}
                />
              </div>
            ))}
            <Button type="submit" variant="secondary" busy={saving}>Save assessment</Button>
          </form>

          {Array.isArray(goal?.weakTopics) && goal.weakTopics.length > 0 && (
            <div className="career-weak-box">
              <strong>Focus areas (&lt;60%):</strong>
              <div className="career-tags">
                {goal.weakTopics.map(wt => <span key={wt} className="career-tag weak">{wt}</span>)}
              </div>
            </div>
          )}
        </section>
      </div>

      <div className="career-grid" style={{ marginTop: 20 }}>
        <section className="card career-card">
          <div className="card-heading">
            <span className="eyebrow">TOPIC ROADMAP</span>
            <span>{completedMods}/{totalMods}</span>
          </div>
          <div className="career-checklist">
            {(goal?.roadmapModules || []).map(mod => (
              <button key={mod.id} type="button" className={`career-check-row ${mod.completed ? 'done' : ''}`} onClick={() => handleToggle(mod.id, 'module')}>
                {mod.completed ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                <span>{mod.title}</span>
                <small>{mod.recommendedDifficulty}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="card career-card">
          <div className="card-heading">
            <span className="eyebrow">WEEKLY LEARNING OBJECTIVES</span>
            <Layers size={18} />
          </div>
          <div className="career-checklist">
            {(goal?.weeklyObjectives || []).map(obj => (
              <button key={obj.id} type="button" className={`career-check-row ${obj.completed ? 'done' : ''}`} onClick={() => handleToggle(obj.id, 'weekly')}>
                {obj.completed ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                <span>{obj.title}</span>
              </button>
            ))}
          </div>

          <div className="career-subblock">
            <span className="eyebrow">DSA PREPARATION FOCUS</span>
            <div className="career-tags">
              {(goal?.dsaFocus || []).map(d => <span key={d} className="career-tag">{d}</span>)}
            </div>
          </div>
        </section>
      </div>

      <div className="career-grid" style={{ marginTop: 20 }}>
        <section className="card career-card">
          <div className="card-heading">
            <span className="eyebrow">INTERVIEW PREPARATION</span>
            {!isPro && <span className="button-pro">PRO</span>}
          </div>
          <ul className="career-questions">
            {(goal?.interviewQuestions || []).map(q => <li key={q}>{q}</li>)}
          </ul>
          {isPro ? <Button variant="secondary" icon={ArrowRight} onClick={() => navigate('interviewer')}>Open Interview Studio</Button> : (
            <div className="career-pro-nudge">
              <LockKeyhole size={15} />
              <span>Unlock full interview question sets, Company Goal Mode, and personalized AI Mentor drills with Pro.</span>
              <Button variant="secondary" icon={ArrowRight} onClick={() => navigate('subscription')}>Explore Pro</Button>
            </div>
          )}
        </section>

        <section className="card career-card">
          <div className="card-heading">
            <span className="eyebrow">PROJECT RECOMMENDATIONS</span>
          </div>
          <div className="career-projects">
            {(goal?.projectRecommendations || []).map(p => (
              <div key={p.title} className="career-project-item">
                <h4>{p.title}</h4>
                <span className="career-tag">{p.stack}</span>
                <p className="muted">{p.outcome}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}

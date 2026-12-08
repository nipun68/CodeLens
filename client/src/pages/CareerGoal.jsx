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

  const isPro = account?.subscription?.plan === 'pro';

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

  const handleSaveRole = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const data = await api('/ai/career-goal', {
        method: 'PUT',
        body: { targetRole: selectedRole, customRoleTitle: customTitle, experienceLevel: level }
      });
      setGoal(data.goal);
      notify('Career goal roadmap updated.');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setSaving(false);
    }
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
              <select value={selectedRole} onChange={e => setSelectedRole(e.target.value)}>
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

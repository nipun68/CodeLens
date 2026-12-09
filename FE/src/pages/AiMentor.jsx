import React, { useEffect, useRef, useState } from 'react';
import {
  Bot, Send, Plus, Trash2, Code2, Sparkles, LockKeyhole,
  AlertCircle, RotateCcw, CheckCircle2, Info, Crown
} from 'lucide-react';
import { api } from '../api.js';
import { Button, PageHeading } from '../components.jsx';
import AiUsageIndicator from '../components/AiUsageIndicator.jsx';
import { getEditorSettings, insertTabIndentation } from '../utils/editorSettings.js';

const MENTOR_MODES = [
  { id: 'general', label: 'General Mentor', pro: false },
  { id: 'explain_code', label: 'Explain Code', pro: false },
  { id: 'explain_error', label: 'Explain Error', pro: false },
  { id: 'hint', label: 'Hint First', pro: false },
  { id: 'complexity', label: 'Big-O Complexity', pro: false },
  { id: 'dsa_tutor', label: 'DSA Tutor', pro: false },
  { id: 'practice_question', label: 'Practice Problem', pro: false },
  { id: 'trace_explain', label: 'Trace Walkthrough', pro: false },
  { id: 'weak_topics', label: 'Weak-Topic Coach', pro: true },
  { id: 'interview_prep', label: 'Interview Prep', pro: true }
];

const STARTER_PROMPTS = [
  'Give me a hint before the full solution for Two Sum using a Hash Table.',
  'Explain Stack vs Queue vs Heap and when to use each.',
  'Walk through time and space complexity of my code below.',
  'Generate a medium Tree traversal practice question.'
];

export default function AiMentor({ account, setAccount, navigate, notify, initialCode = '', initialLanguage = 'javascript', executionContext = null }) {
  const [conversations, setConversations] = useState([]);
  const [activeConvId, setActiveConvId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [mode, setMode] = useState('general');
  const [language, setLanguage] = useState(initialLanguage || 'javascript');
  const [code, setCode] = useState(initialCode || '');
  const [showCodeBox, setShowCodeBox] = useState(Boolean(initialCode));
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastFailedPrompt, setLastFailedPrompt] = useState('');
  const [quota, setQuota] = useState(account?.entitlements?.aiQuota?.mentor || null);
  const [ragStatus, setRagStatus] = useState(null);
  const bodyRef = useRef(null);

  const isPro = ['pro', 'pro_max'].includes(account?.subscription?.plan);

  useEffect(() => {
    if (account?.entitlements?.aiQuota?.mentor) {
      setQuota(account.entitlements.aiQuota.mentor);
    }
  }, [account?.entitlements?.aiQuota?.mentor]);

  const loadConversations = async (resetState = false) => {
    try {
      const data = await api('/ai/mentor/conversations');
      setConversations(data.conversations || []);
      if (data.quota) setQuota(data.quota);
      if (resetState) {
        if (data.conversations?.[0]) {
          setActiveConvId(data.conversations[0].conversationId);
          setMessages(data.conversations[0].messages || []);
        } else {
          setActiveConvId(null);
          setMessages([]);
        }
      } else if (!activeConvId && data.conversations?.[0]) {
        setActiveConvId(data.conversations[0].conversationId);
        setMessages(data.conversations[0].messages || []);
      }
    } catch {}
  };

  useEffect(() => {
    setError('');
    setLastFailedPrompt('');
    loadConversations(true);
    api('/rag/status').then(setRagStatus).catch(() => {});
  }, [account?.id]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [messages, busy, error]);

  const selectConversation = async (convId) => {
    setActiveConvId(convId);
    setError('');
    try {
      const data = await api(`/ai/mentor/conversations/${encodeURIComponent(convId)}`);
      setMessages(data.conversation?.messages || []);
    } catch (e) {
      notify(e.message, 'error');
    }
  };

  const handleNewChat = () => {
    setActiveConvId(null);
    setMessages([]);
    setError('');
    setLastFailedPrompt('');
  };

  const handleDeleteConversation = async (convId) => {
    try {
      await api(`/ai/mentor/conversations/${encodeURIComponent(convId)}`, { method: 'DELETE' });
      setConversations(prev => prev.filter(c => c.conversationId !== convId));
      if (activeConvId === convId) handleNewChat();
      notify('Conversation deleted.');
    } catch (e) {
      notify(e.message, 'error');
    }
  };

  const sendMessage = async (textOverride) => {
    const trimmed = String(textOverride ?? prompt).trim();
    if (!trimmed || busy) return;

    setError('');
    setLastFailedPrompt('');
    setBusy(true);
    if (textOverride === undefined) setPrompt('');

    const tempUser = { id: `tmp-${Date.now()}`, role: 'user', content: trimmed, mode };
    setMessages(prev => [...prev, tempUser]);

    try {
      const data = await api('/ai/mentor/chat', {
        method: 'POST',
        body: {
          conversationId: activeConvId,
          message: trimmed,
          mode,
          code,
          language,
          executionContext: executionContext || { executed: false }
        }
      });

      setActiveConvId(data.conversation.conversationId);
      setMessages(data.conversation.messages || []);
      if (data.quota) {
        setQuota(data.quota);
        setAccount?.(prev => prev?.entitlements ? {
          ...prev,
          entitlements: {
            ...prev.entitlements,
            aiQuota: {
              shared: data.quota,
              mentor: { ...data.quota, assistantType: 'mentor' },
              xyz: { ...data.quota, assistantType: 'xyz' }
            }
          }
        } : prev);
      }
      setConversations(prev => {
        const rest = prev.filter(c => c.conversationId !== data.conversation.conversationId);
        return [data.conversation, ...rest];
      });
    } catch (err) {
      setMessages(prev => prev.filter(m => m.id !== tempUser.id));
      setLastFailedPrompt(trimmed);
      if (err.quota) setQuota(err.quota);
      setError(err.message || 'CodeLens AI Mentor could not respond.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeading
        eyebrow="AZURE AI FOUNDRY · CODING MENTOR"
        title="CodeLens"
        accent="AI Mentor."
        description="Learn algorithms, data structures, debugging, and Big-O complexity with strict separation between static inspection and real execution."
      >
        <Button variant="secondary" icon={Plus} onClick={handleNewChat}>New session</Button>
      </PageHeading>

      <div className="mentor-top-bar">
        <AiUsageIndicator
          quota={quota}
          plan={account?.subscription?.plan || 'free'}
          label="AI Mentor"
          onUpgrade={() => navigate('subscription')}
        />
        <div className="mentor-evidence-banner">
            {executionContext?.executed ? (
            <><CheckCircle2 size={16} /> <span><strong>Verified Runtime Context Attached:</strong> Mentor sees real stdout/diagnostics/traces from your last Studio run.{ragStatus?.configured ? ' Azure AI Search docs enabled.' : ''}</span></>
          ) : (
            <><Info size={16} /> <span><strong>Static Inspection Mode:</strong> No runtime output attached. Mentor will never fabricate execution results.{ragStatus?.configured ? ' Azure AI Search docs enabled.' : ''}</span></>
          )}
        </div>
      </div>

      <div className="mentor-layout">
        <aside className="card mentor-sidebar">
          <div className="mentor-sidebar-head">
            <span className="eyebrow">HISTORY</span>
            <span>{conversations.length}</span>
          </div>
          {conversations.length === 0 ? (
            <p className="muted" style={{ fontSize: '0.88rem' }}>Your Mentor sessions appear here.</p>
          ) : (
            <div className="mentor-conv-list">
              {conversations.map(c => (
                <div key={c.conversationId} className={`mentor-conv-item ${activeConvId === c.conversationId ? 'active' : ''}`}>
                  <button type="button" className="mentor-conv-btn" onClick={() => selectConversation(c.conversationId)}>
                    <span>{c.title || 'Coding Session'}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Delete conversation ${c.title || ''}`}
                    onClick={() => handleDeleteConversation(c.conversationId)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </aside>

        <section className="card mentor-main">
          <div className="mentor-modes" role="tablist" aria-label="Mentor coaching modes">
            {MENTOR_MODES.map(m => {
              const locked = m.pro && !isPro;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === m.id}
                  className={`mentor-mode-chip ${mode === m.id ? 'active' : ''} ${locked ? 'is-locked' : ''}`}
                  onClick={() => {
                    if (locked) {
                      notify('Upgrade to CodeLens Pro to unlock Weak-Topic Coach and Interview Prep.', 'info');
                      navigate('subscription');
                    } else {
                      setMode(m.id);
                    }
                  }}
                >
                  {locked && <LockKeyhole size={12} />}
                  <span>{m.label}</span>
                  {m.pro && <span className="button-pro">PRO</span>}
                </button>
              );
            })}
          </div>

          <div className="mentor-code-toggle">
            <button type="button" className="text-link" onClick={() => setShowCodeBox(v => !v)}>
              <Code2 size={15} /> {showCodeBox ? 'Hide code snippet context' : 'Attach source code context'}
            </button>
          </div>

          {showCodeBox && (
            <div className="mentor-code-box">
              <div className="mentor-code-controls">
                <label>
                  <span>Language</span>
                  <select value={language} onChange={e => setLanguage(e.target.value)}>
                    <option value="javascript">JavaScript</option>
                    <option value="python">Python 3</option>
                    <option value="java">Java 21</option>
                    <option value="cpp">C++17</option>
                  </select>
                </label>
                <span className="muted" style={{ fontSize: '0.82rem' }}>Code attached here is inspected statically unless run in Studio.</span>
              </div>
              <textarea
                rows={5}
                value={code}
                onChange={e => setCode(e.target.value)}
                onKeyDown={e => {
                  if (e.key !== 'Tab') return;
                  e.preventDefault();
                  insertTabIndentation(e.target, code, setCode, getEditorSettings().tabSize);
                }}
                style={{ fontFamily: 'var(--mono)', fontSize: 'var(--editor-font-size, 13px)', tabSize: 'var(--editor-tab-size, 2)' }}
                placeholder="Paste code to explain, debug, or analyze complexity…"
                aria-label="Source code for AI Mentor"
              />
            </div>
          )}

          <div className="mentor-messages" ref={bodyRef} aria-live="polite">
            {messages.length === 0 && (
              <div className="mentor-empty">
                <span className="icon-tile mint"><Bot size={24} /></span>
                <h3>Ask CodeLens AI Mentor</h3>
                <p>Practice Stack, Queue, Heap, Tree, Graph, Linked List, and Hash Table problems with step-by-step hints and honest Big-O feedback.</p>
                <div className="xyz-suggestions">
                  {STARTER_PROMPTS.map(sp => (
                    <button key={sp} type="button" className="xyz-suggestion-chip" onClick={() => sendMessage(sp)}>
                      {sp}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map(m => (
              <div key={m.id} className={`mentor-msg mentor-msg-${m.role}`}>
                <div className="mentor-msg-head">
                  <strong>{m.role === 'user' ? 'You' : 'CodeLens AI Mentor'}</strong>
                  {m.role === 'assistant' && Array.isArray(m.evidenceLabels) && (
                    <div className="mentor-evidence-pills">
                      {m.evidenceLabels.map(lbl => (
                        <span key={lbl} className="mentor-evidence-pill">{lbl}</span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="mentor-msg-body">{m.content}</div>
                {m.role === 'assistant' && Array.isArray(m.sources) && m.sources.length > 0 && (
                  <div className="xyz-msg-sources" style={{ marginTop: 8 }}>
                    <span>Docs used: {m.sources.join(' · ')}</span>
                  </div>
                )}
              </div>
            ))}

            {busy && <div className="mentor-typing"><Sparkles size={15} /> Reasoning with Azure AI Foundry…</div>}

            {error && (
              <div className="xyz-error-box" role="alert">
                <AlertCircle size={16} />
                <span>{error}</span>
                {quota?.exhausted && (
                  <Button variant="secondary" icon={Crown} onClick={() => navigate('subscription')}>Upgrade to Pro</Button>
                )}
                {lastFailedPrompt && !quota?.exhausted && (
                  <button type="button" className="xyz-retry-btn" onClick={() => sendMessage(lastFailedPrompt)}>
                    <RotateCcw size={13} /> Retry
                  </button>
                )}
              </div>
            )}
          </div>

          <form
            className="mentor-compose"
            onSubmit={e => { e.preventDefault(); sendMessage(); }}
          >
            <textarea
              rows={2}
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              placeholder={quota?.exhausted ? 'Quota reached. Upgrade to Pro or wait for reset.' : 'Ask for hints, complexity analysis, DSA explanations, or error help…'}
              aria-label="Prompt for CodeLens AI Mentor"
              disabled={busy}
            />
            <Button type="submit" icon={Send} busy={busy} disabled={!prompt.trim()}>Send</Button>
          </form>
        </section>
      </div>
    </>
  );
}

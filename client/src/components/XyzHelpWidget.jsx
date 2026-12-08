import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MessageSquare, X, Send, Trash2, RotateCcw, Sparkles, AlertCircle, BookOpen, GripHorizontal } from 'lucide-react';
import { api } from '../api.js';
import AiUsageIndicator from './AiUsageIndicator.jsx';

const POS_STORAGE_KEY = 'codelens-xyz-position';
const VIEWPORT_MARGIN = 10;
const DRAG_THRESHOLD_PX = 5;

const SUGGESTED_QUESTIONS = [
  'How do I run Python, Java, or C++ code?',
  'What is included in Free vs Pro?',
  'How do Razorpay payments and invoices work?',
  'Why am I seeing a JUDGE0_URL error?'
];

function clampPosition(x, y, width, height) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxX = Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN);
  const maxY = Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN);
  return {
    x: Math.round(Math.min(Math.max(VIEWPORT_MARGIN, x), maxX)),
    y: Math.round(Math.min(Math.max(VIEWPORT_MARGIN, y), maxY))
  };
}

function loadSavedPosition() {
  try {
    const raw = localStorage.getItem(POS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {}
  return null;
}

export default function XyzHelpWidget({ account, setAccount, navigate }) {
  const [open, setOpen] = useState(false);
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastFailedPrompt, setLastFailedPrompt] = useState('');
  const [quota, setQuota] = useState(account?.entitlements?.aiQuota?.xyz || null);
  const [position, setPosition] = useState(() => loadSavedPosition());
  const [isDragging, setIsDragging] = useState(false);
  const [ragStatus, setRagStatus] = useState(null);

  const rootRef = useRef(null);
  const bodyRef = useRef(null);
  const inputRef = useRef(null);
  const dragSessionRef = useRef(null);
  const suppressNextToggleRef = useRef(false);
  const preOpenPosRef = useRef(null);
  const movedWhileOpenRef = useRef(false);
  const prevAccountIdRef = useRef(account?.id || null);

  // Sync per-user quota cleanly and reset chat state whenever authenticated account changes
  useEffect(() => {
    const currentId = account?.id || null;
    const accountChanged = prevAccountIdRef.current !== currentId;
    if (accountChanged) {
      prevAccountIdRef.current = currentId;
      setConversationId(null);
      setMessages([]);
      setError('');
      setLastFailedPrompt('');
      setQuota(account?.entitlements?.aiQuota?.xyz || null);
      if (currentId) {
        api('/ai/xyz/conversations')
          .then(d => {
            if (d?.quota) setQuota(d.quota);
          })
          .catch(() => {});
      }
      return;
    }
    if (account?.entitlements?.aiQuota?.xyz) {
      setQuota(account.entitlements.aiQuota.xyz);
    }
  }, [account?.id, account?.entitlements?.aiQuota?.xyz]);

  const alignSide = position && typeof window !== 'undefined' && (position.x + 195 < window.innerWidth / 2)
    ? 'left'
    : 'right';

  const clampRootIntoViewport = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    setPosition(prev => {
      if (!prev) return prev;
      const next = clampPosition(prev.x, prev.y, rect.width, rect.height);
      if (next.x === prev.x && next.y === prev.y) return prev;
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    clampRootIntoViewport();
  }, [open, clampRootIntoViewport]);

  useEffect(() => {
    const onResize = () => clampRootIntoViewport();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clampRootIntoViewport]);

  useEffect(() => {
    if (!position) return;
    try {
      localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(position));
    } catch {}
  }, [position]);

  const startDrag = useCallback((e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('button:not(.xyz-launcher), a, input, textarea, select')) return;

    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();

    dragSessionRef.current = {
      pointerId: e.pointerId,
      startedOnLauncher: Boolean(e.currentTarget.classList?.contains('xyz-launcher')),
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      width: rect.width,
      height: rect.height,
      moved: false
    };

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {}
  }, []);

  useEffect(() => {
    const onPointerMove = (e) => {
      const session = dragSessionRef.current;
      if (!session) return;
      if (e.pointerId !== undefined && session.pointerId !== undefined && e.pointerId !== session.pointerId) return;

      const dx = e.clientX - session.startClientX;
      const dy = e.clientY - session.startClientY;

      if (!session.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
        session.moved = true;
        setIsDragging(true);
        if (open) movedWhileOpenRef.current = true;
      }

      if (session.moved) {
        e.preventDefault();
        const next = clampPosition(
          session.originX + dx,
          session.originY + dy,
          session.width,
          session.height
        );
        setPosition(next);
      }
    };

    const onPointerUp = (e) => {
      const session = dragSessionRef.current;
      if (!session) return;
      if (e.pointerId !== undefined && session.pointerId !== undefined && e.pointerId !== session.pointerId) return;

      if (session.moved && session.startedOnLauncher) {
        suppressNextToggleRef.current = true;
        setTimeout(() => { suppressNextToggleRef.current = false; }, 120);
      }

      dragSessionRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [open]);

  const openPanel = useCallback(() => {
    const el = rootRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      preOpenPosRef.current = position || { x: Math.round(rect.left), y: Math.round(rect.top) };
      movedWhileOpenRef.current = false;
      if (position) {
        const estPanelH = Math.min(560, window.innerHeight - 100) + rect.height + 12;
        const estPanelW = Math.max(rect.width, Math.min(390, window.innerWidth - 24));
        const nextY = position.y > window.innerHeight / 2
          ? position.y + rect.height - estPanelH
          : position.y;
        const nextX = alignSide === 'right'
          ? position.x + rect.width - estPanelW
          : position.x;
        setPosition(clampPosition(nextX, nextY, estPanelW, estPanelH));
      }
    }
    setOpen(true);
  }, [alignSide, position]);

  const closePanel = useCallback(() => {
    const el = rootRef.current;
    if (!movedWhileOpenRef.current && preOpenPosRef.current) {
      setPosition(preOpenPosRef.current);
    } else if (el && position) {
      const rect = el.getBoundingClientRect();
      const launcherBtn = el.querySelector('.xyz-launcher');
      const lw = launcherBtn?.offsetWidth || 120;
      const lh = launcherBtn?.offsetHeight || 44;
      const nextX = alignSide === 'right' ? rect.right - lw : rect.left;
      const nextY = rect.bottom - lh;
      setPosition(clampPosition(nextX, nextY, lw, lh));
    }
    preOpenPosRef.current = null;
    setOpen(false);
  }, [alignSide, position]);

  const toggleOpen = useCallback(() => {
    if (suppressNextToggleRef.current) {
      suppressNextToggleRef.current = false;
      return;
    }
    if (open) {
      closePanel();
    } else {
      openPanel();
    }
  }, [open, openPanel, closePanel]);

  useEffect(() => {
    if (account?.entitlements?.aiQuota?.xyz) {
      setQuota(account.entitlements.aiQuota.xyz);
    }
  }, [account?.entitlements?.aiQuota?.xyz]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    api('/rag/status').then(setRagStatus).catch(() => {});
    api('/ai/xyz/conversations')
      .then(data => {
        if (data.quota) setQuota(data.quota);
        const latest = data.conversations?.[0];
        if (latest) {
          setConversationId(latest.conversationId);
          setMessages(latest.messages || []);
        }
      })
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [messages, busy, error]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && open) closePanel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, closePanel]);

  const sendMessage = async (textToSend) => {
    const trimmed = String(textToSend ?? input).trim();
    if (!trimmed || busy) return;

    setError('');
    setLastFailedPrompt('');
    setBusy(true);
    if (textToSend === undefined) setInput('');

    const optimisticUser = { id: `tmp-${Date.now()}`, role: 'user', content: trimmed };
    setMessages(prev => [...prev, optimisticUser]);

    try {
      const data = await api('/ai/xyz/chat', {
        method: 'POST',
        body: { conversationId, message: trimmed }
      });
      setConversationId(data.conversation.conversationId);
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
    } catch (err) {
      setMessages(prev => prev.filter(m => m.id !== optimisticUser.id));
      setLastFailedPrompt(trimmed);
      if (err.quota) setQuota(err.quota);
      setError(err.message || 'XYZ could not respond right now.');
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (busy) return;
    if (conversationId) {
      try {
        await api(`/ai/xyz/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE' });
      } catch {}
    }
    setConversationId(null);
    setMessages([]);
    setError('');
    setLastFailedPrompt('');
  };

  const resetPosition = useCallback(() => {
    setPosition(null);
    preOpenPosRef.current = null;
    movedWhileOpenRef.current = false;
    try { localStorage.removeItem(POS_STORAGE_KEY); } catch {}
  }, []);

  const rootStyle = position
    ? { left: `${position.x}px`, top: `${position.y}px`, right: 'auto', bottom: 'auto' }
    : undefined;

  return (
    <div
      ref={rootRef}
      style={rootStyle}
      className={`xyz-widget-root align-${alignSide} ${isDragging ? 'is-dragging' : ''}`}
    >
      {open && (
        <section
          className="xyz-panel"
          role="dialog"
          aria-modal="false"
          aria-label="XYZ Website Help Assistant"
        >
          <header
            className="xyz-panel-header"
            onPointerDown={startDrag}
            onDoubleClick={resetPosition}
            title="Drag to move XYZ anywhere on screen (double-click to reset)"
          >
            <div className="xyz-panel-brand">
              <span className="xyz-drag-grip" aria-hidden="true">
                <GripHorizontal size={15} />
              </span>
              <span className="xyz-avatar" aria-hidden="true">XYZ</span>
              <div>
                <h3>XYZ · CodeLens Help</h3>
                <p>Product guide, billing &amp; troubleshooting</p>
              </div>
            </div>
            <div className="xyz-panel-actions">
              <button
                type="button"
                className="icon-btn"
                onClick={handleClear}
                aria-label="Clear XYZ chat"
                title="Clear chat"
                disabled={busy || messages.length === 0}
              >
                <Trash2 size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={closePanel}
                aria-label="Close XYZ Help Assistant"
              >
                <X size={18} />
              </button>
            </div>
          </header>

          {quota && (
            <div className="xyz-quota-bar">
              <AiUsageIndicator
                quota={quota}
                plan={account?.subscription?.plan || 'free'}
                label="XYZ Help"
                compact
                onUpgrade={() => { setOpen(false); navigate?.('subscription'); }}
              />
            </div>
          )}

          <div className="xyz-messages" ref={bodyRef} aria-live="polite">
            {messages.length === 0 && (
              <div className="xyz-welcome">
                <div className="xyz-welcome-badge">
                  <Sparkles size={15} /> {ragStatus?.configured ? 'Azure AI Search RAG Active' : 'Grounded in CodeLens Docs'}
                </div>
                <h4>Hi! I’m XYZ, your CodeLens assistant.</h4>
                <p>Ask me about code execution, data-structure visualizers, Free vs Pro vs Pro Max plans, Razorpay payments, invoices, or account settings.</p>
                <div className="xyz-suggestions">
                  {SUGGESTED_QUESTIONS.map(q => (
                    <button key={q} type="button" className="xyz-suggestion-chip" onClick={() => sendMessage(q)}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map(m => (
              <div key={m.id} className={`xyz-msg xyz-msg-${m.role}`}>
                <div className="xyz-msg-bubble">
                  <p>{m.content}</p>
                  {Array.isArray(m.sources) && m.sources.length > 0 && (
                    <div className="xyz-msg-sources">
                      <BookOpen size={11} />
                      <span>Sources: {m.sources.join(' · ')}</span>
                    </div>
                  )}
                </div>
              </div>
            ))}

            {busy && (
              <div className="xyz-msg xyz-msg-assistant">
                <div className="xyz-msg-bubble xyz-typing">XYZ is checking CodeLens docs…</div>
              </div>
            )}

            {error && (
              <div className="xyz-error-box" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
                {lastFailedPrompt && (
                  <button type="button" className="xyz-retry-btn" onClick={() => sendMessage(lastFailedPrompt)}>
                    <RotateCcw size={13} /> Retry
                  </button>
                )}
              </div>
            )}
          </div>

          <form
            className="xyz-input-row"
            onSubmit={e => { e.preventDefault(); sendMessage(); }}
          >
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="Ask XYZ about CodeLens…"
              aria-label="Message XYZ Help Assistant"
              maxLength={1500}
              disabled={busy}
            />
            <button type="submit" className="xyz-send-btn" disabled={busy || !input.trim()} aria-label="Send message to XYZ">
              <Send size={16} />
            </button>
          </form>
        </section>
      )}

      <button
        type="button"
        className={`xyz-launcher ${open ? 'is-open' : ''}`}
        onPointerDown={startDrag}
        onClick={toggleOpen}
        aria-expanded={open}
        aria-label={open ? 'Hide XYZ Help Assistant' : 'Open XYZ Help Assistant'}
        title="Click to toggle · Drag to move anywhere on screen"
      >
        <GripHorizontal size={15} className="xyz-launcher-grip" aria-hidden="true" />
        {open ? <X size={20} /> : <MessageSquare size={20} />}
        <span>Ask XYZ</span>
      </button>
    </div>
  );
}

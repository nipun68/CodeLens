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

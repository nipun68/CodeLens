import React, { useEffect, useRef, useState } from 'react';
import {
  Bot, Send, Plus, Trash2, Code2, Sparkles, LockKeyhole,
  AlertCircle, RotateCcw, CheckCircle2, Info, Crown
} from 'lucide-react';
import { api } from '../api.js';
import { Button, PageHeading } from '../components.jsx';
import AiUsageIndicator from '../components/AiUsageIndicator.jsx';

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

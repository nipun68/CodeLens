import React, { useState } from 'react';
import { Search, ArrowUpRight, Download, Trash2, Copy, Bookmark, Plus, Pencil } from 'lucide-react';
import { Button, EmptyState, Field, Modal, PageHeading } from '../components.jsx';
import { downloadFile } from '../api.js';
import { getEditorSettings, insertTabIndentation } from '../utils/editorSettings.js';

const SNIPPET_LANGUAGES = [
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'java', label: 'Java' },
  { value: 'cpp', label: 'C++' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
];

export default function Snippets({ account, mutate, notify, openSnippet }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [editorTarget, setEditorTarget] = useState(null); // null | { mode: 'create' | 'edit', id?, title, language, tagsText, code }
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const snippets = account.snippets.filter(s =>
    (filter === 'all' || s.language === filter) &&
    `${s.title} ${s.tags.join(' ')} ${s.code}`.toLowerCase().includes(query.toLowerCase())
  );

  const openCreateModal = () => {
    setFormError('');
    setEditorTarget({
      mode: 'create',
      title: '',
      language: filter !== 'all' ? filter : 'javascript',
      tagsText: '',
      code: '',
    });
  };

  const openEditModal = (snippet) => {
    setFormError('');
    setEditorTarget({
      mode: 'edit',
      id: snippet.id,
      title: snippet.title,
      language: snippet.language,
      tagsText: (snippet.tags || []).join(', '),
      code: snippet.code,
    });
  };

  const saveSnippet = async (e) => {
    e.preventDefault();
    if (!editorTarget) return;

    const title = editorTarget.title.trim();
    const code = editorTarget.code;
    if (!title) {
      setFormError('Please enter a name for your snippet.');
      return;
    }
    if (!code.trim()) {
      setFormError('Please enter some code for your snippet.');
      return;
    }

    const tags = editorTarget.tagsText
      .split(',')
      .map(t => t.trim().replace(/^#/, ''))
      .filter(Boolean)
      .slice(0, 5);

    setBusy(true);
    setFormError('');
    try {
      if (editorTarget.mode === 'create') {
        await mutate(
          '/snippets',
          { title, code, language: editorTarget.language, tags },
          'POST',
          'Snippet added to your library.'
        );
      } else {
        const updatedAccount = await mutate(
          `/snippets/${editorTarget.id}`,
          { title, code, language: editorTarget.language, tags },
          'PATCH',
          'Snippet updated.'
        );
        if (selected?.id === editorTarget.id) {
          const refreshed = updatedAccount?.snippets?.find(s => s.id === editorTarget.id);
          if (refreshed) setSelected(refreshed);
        }
      }
      setEditorTarget(null);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await mutate(`/snippets/${deleteTarget.id}`, undefined, 'DELETE', 'Snippet removed from your library.');
      setDeleteTarget(null);
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const exportSnippet = s => {
    downloadFile(`${s.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${s.language === 'javascript' ? 'js' : s.language}`, s.code);
    notify('Snippet exported. Take it somewhere good.');
  };

  return <>
    <PageHeading
      eyebrow="YOUR PERSONAL TOOLBOX"
      title="Save the good bits."
      accent="Build on them."
      description="Little solutions, useful patterns, and the code you’ll be glad you kept."
    >
      <Button icon={Plus} onClick={openCreateModal}>New snippet</Button>
    </PageHeading>
    <div className="snippet-controls">
      <div className="search-input">
        <Search size={18} />
        <input placeholder="Search your snippets…" aria-label="Search snippets" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <div className="segmented snippet-filters">
        {['all', 'javascript', 'python', 'java', 'cpp', 'html', 'css'].map(f => (
          <button key={f} className={filter === f ? 'selected' : ''} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All snippets' : f === 'javascript' ? 'JavaScript' : f.toUpperCase()}
          </button>
        ))}
      </div>
      <button
        className="icon-btn export-all"
        aria-label="Export entire snippet library as JSON"
        onClick={() => {
          downloadFile('devpulse-snippets.json', JSON.stringify(account.snippets, null, 2), 'application/json');
          notify('Your snippet library was exported.');
        }}
      >
        <Download size={20} />
      </button>
    </div>
    <div className="library-caption">
      <span>{snippets.length} {snippets.length === 1 ? 'snippet' : 'snippets'} in view</span>
      <span>{account.subscription.plan === 'pro' ? `${account.snippets.length} / 500 library safety limit` : `${account.snippets.length} / 5 free snippets`}</span>
    </div>
    {snippets.length ? (
      <div className="snippets-grid">
        {snippets.map(s => (
          <article className="card snippet-card" key={s.id}>
            <div className="snippet-card-top">
              <span className={`language-badge ${s.language}`}>{s.language === 'javascript' ? 'JS' : s.language.toUpperCase()}</span>
              <span>{new Date(s.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
              <div style={{ display: 'flex', gap: '4px' }}>
                <button className="icon-btn" aria-label={`Edit ${s.title}`} title="Rename or edit snippet" onClick={() => openEditModal(s)}>
                  <Pencil size={15} />
                </button>
                <button className="icon-btn" aria-label={`Delete ${s.title}`} title="Delete snippet" onClick={() => setDeleteTarget(s)}>
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
            <button className="snippet-title" onClick={() => setSelected(s)}>
              <h2>{s.title}</h2>
              <ArrowUpRight size={19} />
            </button>
            <button className="snippet-code-button" onClick={() => setSelected(s)} aria-label={`Preview ${s.title}`}>
              <pre>{s.code.split('\n').slice(0, 7).join('\n')}</pre>
              <div className="code-preview-fade" />
            </button>
            <div className="snippet-tags">
              {s.tags.length ? s.tags.map(t => <span key={t}>#{t}</span>) : <span>#untagged</span>}
            </div>
            <div className="snippet-card-footer">
              <button className="text-link" onClick={() => openSnippet(s)}>Open in workspace<ArrowUpRight size={16} /></button>
              <button className="icon-btn" aria-label={`Export ${s.title}`} onClick={() => exportSnippet(s)}><Download size={17} /></button>
            </div>
          </article>
        ))}
        <button className="new-snippet-card" onClick={openCreateModal}>
          <span className="icon-tile mint"><Plus size={25} /></span>
          <h3>Your next useful little thing.</h3>
          <p>Write something worth keeping.</p>
          <span>Create a snippet<ArrowUpRight size={16} /></span>
        </button>
      </div>
    ) : (
      <section className="card">
        <EmptyState
          icon={Bookmark}
          title={query || filter !== 'all' ? 'No breadcrumbs here. Yet.' : 'A little library, a lot of possibility.'}
          description={query || filter !== 'all' ? 'Try another search or choose a different language.' : 'Save your first named snippet right here or from the workspace.'}
        >
          <Button
            variant="secondary"
            icon={query || filter !== 'all' ? undefined : Plus}
            onClick={() => {
              if (query || filter !== 'all') { setQuery(''); setFilter('all'); }
              else openCreateModal();
            }}
          >
            {query || filter !== 'all' ? 'Clear filters' : 'New snippet'}
          </Button>
        </EmptyState>
      </section>
    )}
    {selected && (
      <Modal title={selected.title} subtitle={`${selected.language.toUpperCase()} · ${selected.code.split('\n').length} lines`} wide onClose={() => setSelected(null)}>
        <pre className="snippet-full-code">{selected.code}</pre>
        <div className="modal-actions">
          <Button variant="secondary" icon={Pencil} onClick={() => openEditModal(selected)}>Rename / Edit</Button>
          <Button variant="secondary" icon={Copy} onClick={async () => { try { await navigator.clipboard.writeText(selected.code); notify('Copied to clipboard.'); } catch { notify('Clipboard access was denied. Use Export instead.', 'error'); } }}>Copy</Button>
          <Button variant="secondary" icon={Download} onClick={() => exportSnippet(selected)}>Export</Button>
          <Button icon={ArrowUpRight} onClick={() => { openSnippet(selected); setSelected(null); }}>Open in workspace</Button>
        </div>
      </Modal>
    )}
    {editorTarget && (
      <Modal
        title={editorTarget.mode === 'create' ? 'New snippet' : 'Edit snippet'}
        subtitle={editorTarget.mode === 'create' ? 'Give your snippet a name and save it to your library.' : 'Update the snippet name, tags, language, or code.'}
        wide
        onClose={() => setEditorTarget(null)}
      >
        <form onSubmit={saveSnippet}>
          <div className="form-grid">
            <Field label="Snippet name" className="full-width">
              <input
                autoFocus
                required
                maxLength={100}
                value={editorTarget.title}
                onChange={e => setEditorTarget({ ...editorTarget, title: e.target.value })}
                placeholder="e.g. Binary search helper"
              />
            </Field>
            <Field label="Language">
              <select
                value={editorTarget.language}
                onChange={e => setEditorTarget({ ...editorTarget, language: e.target.value })}
              >
                {SNIPPET_LANGUAGES.map(l => (
                  <option key={l.value} value={l.value}>{l.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Tags (comma-separated, optional)">
              <input
                maxLength={140}
                value={editorTarget.tagsText}
                onChange={e => setEditorTarget({ ...editorTarget, tagsText: e.target.value })}
                placeholder="arrays, binary-search"
              />
            </Field>
            <Field label="Code" className="full-width">
              <textarea
                required
                rows={10}
                maxLength={30000}
                value={editorTarget.code}
                onChange={e => setEditorTarget({ ...editorTarget, code: e.target.value })}
                onKeyDown={e => {
                  if (e.key !== 'Tab') return;
                  e.preventDefault();
                  insertTabIndentation(
                    e.target,
                    editorTarget.code,
                    next => setEditorTarget(prev => ({ ...prev, code: next })),
                    getEditorSettings().tabSize
                  );
                }}
                placeholder="Paste or write your code snippet here…"
                style={{ fontFamily: "'JetBrains Mono', 'IBM Plex Mono', monospace", fontSize: 'var(--editor-font-size, 13px)', lineHeight: 1.55, tabSize: 'var(--editor-tab-size, 2)' }}
              />
            </Field>
          </div>
          {formError && <p className="form-error" role="alert">{formError}</p>}
          <div className="modal-actions" style={{ marginTop: '16px' }}>
            <Button variant="ghost" type="button" onClick={() => setEditorTarget(null)}>Cancel</Button>
            <Button type="submit" busy={busy} icon={editorTarget.mode === 'create' ? Plus : Pencil}>
              {editorTarget.mode === 'create' ? 'Save snippet' : 'Save changes'}
            </Button>
          </div>
        </form>
      </Modal>
    )}
    {deleteTarget && (
      <Modal title="Let this snippet go?" subtitle={`“${deleteTarget.title}” will be permanently removed from your library.`} onClose={() => setDeleteTarget(null)}>
        <p className="muted">You can export it first if you’d like a copy.</p>
        <div className="modal-actions">
          <Button variant="secondary" onClick={() => setDeleteTarget(null)}>Keep it</Button>
          <Button variant="danger" icon={Trash2} busy={busy} onClick={remove}>Delete snippet</Button>
        </div>
      </Modal>
    )}
  </>;
}

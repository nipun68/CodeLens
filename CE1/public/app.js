const apiStatus = document.getElementById('api-status');
const snippetForm = document.getElementById('snippet-form');
const snippetTitle = document.getElementById('snippet-title');
const snippetLanguage = document.getElementById('snippet-language');
const snippetCode = document.getElementById('snippet-code');
const runJsBtn = document.getElementById('run-js-btn');
const runOutput = document.getElementById('run-output');
const snippetList = document.getElementById('snippet-list');
const snippetCount = document.getElementById('snippet-count');
const searchInput = document.getElementById('search-input');
const checkinForm = document.getElementById('checkin-form');
const checkinMood = document.getElementById('checkin-mood');
const checkinNote = document.getElementById('checkin-note');
const checkinList = document.getElementById('checkin-list');

let allSnippets = [];

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderSnippets() {
  const q = searchInput.value.trim().toLowerCase();
  const filtered = allSnippets.filter(s =>
    `${s.title} ${s.language} ${s.code}`.toLowerCase().includes(q)
  );
  snippetCount.textContent = String(filtered.length);

  if (!filtered.length) {
    snippetList.innerHTML = '<p style="color: var(--muted); margin: 0;">No snippets match your search.</p>';
    return;
  }

  snippetList.innerHTML = filtered.map(s => `
    <article class="snippet-item" data-id="${escapeHtml(s.id)}">
      <div class="snippet-top">
        <span class="lang-pill">${escapeHtml(s.language)}</span>
        <small style="color: var(--muted)">${new Date(s.createdAt).toLocaleDateString()}</small>
      </div>
      <h3>${escapeHtml(s.title)}</h3>
      <pre>${escapeHtml(s.code)}</pre>
      <div class="snippet-actions">
        <button type="button" class="btn btn-secondary rename-btn">Rename</button>
        <button type="button" class="btn btn-danger delete-btn">Delete</button>
      </div>
    </article>
  `).join('');

  snippetList.querySelectorAll('.rename-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.closest('.snippet-item').dataset.id;
      const existing = allSnippets.find(s => s.id === id);
      const nextTitle = prompt('Enter new snippet name:', existing?.title || '');
      if (!nextTitle || !nextTitle.trim()) return;
      const data = await api(`/api/snippets/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { title: nextTitle.trim() }
      });
      allSnippets = data.snippets;
      renderSnippets();
    });
  });

  snippetList.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.closest('.snippet-item').dataset.id;
      const data = await api(`/api/snippets/${encodeURIComponent(id)}`, { method: 'DELETE' });
      allSnippets = data.snippets;
      renderSnippets();
    });
  });
}

function renderCheckins(checkins) {
  if (!checkins.length) {
    checkinList.innerHTML = '<li style="color: var(--muted)">No check-ins yet.</li>';
    return;
  }
  checkinList.innerHTML = checkins.slice(0, 5).map(c => `
    <li>
      <strong>[${escapeHtml(c.mood)}]</strong> ${escapeHtml(c.note)}
      <div style="font-size: 0.75rem; color: var(--muted); margin-top: 4px;">${new Date(c.date).toLocaleString()}</div>
    </li>
  `).join('');
}

snippetForm.addEventListener('submit', async e => {
  e.preventDefault();
  const data = await api('/api/snippets', {
    method: 'POST',
    body: {
      title: snippetTitle.value.trim(),
      language: snippetLanguage.value,
      code: snippetCode.value
    }
  });
  allSnippets = data.snippets;
  snippetTitle.value = '';
  snippetCode.value = '';
  renderSnippets();
});

runJsBtn.addEventListener('click', () => {
  runOutput.hidden = false;
  if (snippetLanguage.value !== 'javascript') {
    runOutput.textContent = 'Browser preview only executes JavaScript. Save snippet to store it.';
    return;
  }
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
  try {
    new Function(snippetCode.value)();
    runOutput.textContent = logs.length ? logs.join('\n') : '(Ran with no console.log output)';
  } catch (err) {
    runOutput.textContent = `Error: ${err.message}`;
  } finally {
    console.log = origLog;
  }
});

checkinForm.addEventListener('submit', async e => {
  e.preventDefault();
  const data = await api('/api/checkins', {
    method: 'POST',
    body: { mood: checkinMood.value, note: checkinNote.value.trim() }
  });
  checkinNote.value = '';
  renderCheckins(data.checkins);
});

searchInput.addEventListener('input', renderSnippets);

async function init() {
  try {
    const health = await api('/api/health');
    apiStatus.textContent = `${health.storage} · Port ${health.port}`;
    const [snipData, checkData] = await Promise.all([api('/api/snippets'), api('/api/checkins')]);
    allSnippets = snipData.snippets;
    renderSnippets();
    renderCheckins(checkData.checkins);
  } catch (err) {
    apiStatus.textContent = `API error: ${err.message}`;
  }
}

init();

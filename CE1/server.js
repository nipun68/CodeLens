import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.CE1_PORT || process.env.PORT) || 3002;
const DATA_FILE = path.resolve(process.env.CE1_DATA_FILE || path.join(__dirname, 'data', 'ce1-store.json'));
const PUBLIC_DIR = path.join(__dirname, 'public');

app.use(express.json({ limit: '100kb' }));
app.use(express.static(PUBLIC_DIR));

async function readStore() {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      snippets: Array.isArray(parsed.snippets) ? parsed.snippets : [],
      checkins: Array.isArray(parsed.checkins) ? parsed.checkins : []
    };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const starter = {
      snippets: [
        {
          id: randomUUID(),
          title: 'Binary Search (Starter)',
          language: 'javascript',
          code: 'function binarySearch(arr, target) {\n  let low = 0, high = arr.length - 1;\n  while (low <= high) {\n    const mid = Math.floor((low + high) / 2);\n    if (arr[mid] === target) return mid;\n    if (arr[mid] < target) low = mid + 1;\n    else high = mid - 1;\n  }\n  return -1;\n}\nconsole.log(binarySearch([10, 20, 30, 40, 50], 40));',
          createdAt: new Date().toISOString()
        }
      ],
      checkins: []
    };
    await writeStore(starter);
    return starter;
  }
}

async function writeStore(data) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, project: 'CodeLens CE1', storage: 'JSON File API', port: PORT });
});

app.get('/api/snippets', async (_req, res, next) => {
  try {
    const store = await readStore();
    res.json({ snippets: store.snippets });
  } catch (err) {
    next(err);
  }
});

app.post('/api/snippets', async (req, res, next) => {
  try {
    const title = String(req.body?.title || '').trim();
    const language = String(req.body?.language || 'javascript').trim().toLowerCase();
    const code = String(req.body?.code || '');
    if (!title || title.length > 100) return res.status(400).json({ error: 'Snippet name must be 1-100 characters.' });
    if (!code.trim()) return res.status(400).json({ error: 'Snippet code cannot be empty.' });
    if (!['javascript', 'html', 'css', 'python', 'java', 'cpp'].includes(language)) {
      return res.status(400).json({ error: 'Unsupported language.' });
    }

    const store = await readStore();
    const snippet = { id: randomUUID(), title, language, code, createdAt: new Date().toISOString() };
    store.snippets.unshift(snippet);
    await writeStore(store);
    res.status(201).json({ snippet, snippets: store.snippets });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/snippets/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    const idx = store.snippets.findIndex(s => s.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Snippet not found.' });

    const title = req.body?.title !== undefined ? String(req.body.title).trim() : store.snippets[idx].title;
    const code = req.body?.code !== undefined ? String(req.body.code) : store.snippets[idx].code;
    if (!title || title.length > 100) return res.status(400).json({ error: 'Snippet name must be 1-100 characters.' });

    store.snippets[idx] = { ...store.snippets[idx], title, code, updatedAt: new Date().toISOString() };
    await writeStore(store);
    res.json({ snippet: store.snippets[idx], snippets: store.snippets });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/snippets/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    const nextSnippets = store.snippets.filter(s => s.id !== req.params.id);
    if (nextSnippets.length === store.snippets.length) {
      return res.status(404).json({ error: 'Snippet not found.' });
    }
    store.snippets = nextSnippets;
    await writeStore(store);
    res.json({ snippets: store.snippets });
  } catch (err) {
    next(err);
  }
});

app.get('/api/checkins', async (_req, res, next) => {
  try {
    const store = await readStore();
    res.json({ checkins: store.checkins });
  } catch (err) {
    next(err);
  }
});

app.post('/api/checkins', async (req, res, next) => {
  try {
    const note = String(req.body?.note || '').trim();
    const mood = String(req.body?.mood || 'focused').trim();
    if (!note || note.length > 500) return res.status(400).json({ error: 'Reflection note must be 1-500 characters.' });
    const store = await readStore();
    const entry = { id: randomUUID(), note, mood, date: new Date().toISOString() };
    store.checkins.unshift(entry);
    await writeStore(store);
    res.status(201).json({ entry, checkins: store.checkins });
  } catch (err) {
    next(err);
  }
});

app.use((err, _req, res, _next) => {
  console.error('[CE1 Server Error]:', err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`CodeLens CE1 Server running at http://localhost:${PORT}`);
});

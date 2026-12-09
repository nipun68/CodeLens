import { randomUUID } from 'node:crypto';
import { getAccount, mutateAccount } from '../models/index.js';
import { getSubscriptionStatus } from '../services/entitlementService.js';
import { fail, text, publicAccountWithEntitlements } from '../middleware/authMiddleware.js';

const ALLOWED_LANGUAGES = new Set(['javascript', 'html', 'css', 'python', 'java', 'cpp']);

function parseTags(rawTags) {
  if (!Array.isArray(rawTags)) return [];
  return rawTags
    .map(t => (typeof t === 'string' ? t.trim() : ''))
    .filter(Boolean)
    .slice(0, 5)
    .map(t => text(t, 'Tag', 25));
}

export const createSnippet = async (req, res, stripe = null, demoBilling = true) => {
  const title = text(req.body.title, 'Title', 100);
  const code = text(req.body.code, 'Code', 30000);
  const language = req.body.language;
  if (!ALLOWED_LANGUAGES.has(language)) fail('Unsupported language.');
  const tags = parseTags(req.body.tags);

  const currentAccount = await getAccount(req.accountId);
  if (!currentAccount) fail('Please sign in again.', 401);
  const sub = await getSubscriptionStatus(currentAccount);
  const maxSnippets = sub.planConfig.entitlements.maxSnippets;

  const { account } = await mutateAccount(req.accountId, a => {
    if (sub.tier !== 'pro' && a.state.snippets.length >= maxSnippets) fail(`Your free library holds ${maxSnippets} snippets. Upgrade to Pro for more.`, 403);
    if (a.state.snippets.length >= maxSnippets) fail(`Your library has reached its ${maxSnippets}-snippet safety limit.`, 403);
    a.state.snippets.unshift({ id: randomUUID(), title, code, language, tags, createdAt: new Date().toISOString() });
  });

  res.status(201).json(await publicAccountWithEntitlements(account, stripe, demoBilling));
};

export const updateSnippet = async (req, res, stripe = null, demoBilling = true) => {
  const hasTitle = req.body.title !== undefined;
  const hasCode = req.body.code !== undefined;
  const hasLanguage = req.body.language !== undefined;
  const hasTags = req.body.tags !== undefined;

  if (!hasTitle && !hasCode && !hasLanguage && !hasTags) {
    fail('Provide at least one snippet field to update.');
  }

  const title = hasTitle ? text(req.body.title, 'Title', 100) : undefined;
  const code = hasCode ? text(req.body.code, 'Code', 30000) : undefined;
  const language = hasLanguage ? req.body.language : undefined;
  if (hasLanguage && !ALLOWED_LANGUAGES.has(language)) fail('Unsupported language.');
  const tags = hasTags ? parseTags(req.body.tags) : undefined;

  const { account } = await mutateAccount(req.accountId, a => {
    const idx = a.state.snippets.findIndex(s => s.id === req.params.id);
    if (idx === -1) fail('Snippet not found.', 404);
    const existing = a.state.snippets[idx];
    a.state.snippets[idx] = {
      ...existing,
      ...(title !== undefined ? { title } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(language !== undefined ? { language } : {}),
      ...(tags !== undefined ? { tags } : {}),
      updatedAt: new Date().toISOString()
    };
  });

  res.json(await publicAccountWithEntitlements(account, stripe, demoBilling));
};

export const deleteSnippet = async (req, res, stripe = null, demoBilling = true) => {
  const { account } = await mutateAccount(req.accountId, a => {
    if (!a.state.snippets.some(s => s.id === req.params.id)) fail('Snippet not found.', 404);
    a.state.snippets = a.state.snippets.filter(s => s.id !== req.params.id);
  });

  res.json(await publicAccountWithEntitlements(account, stripe, demoBilling));
};

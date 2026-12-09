/**
 * RAG Citation Formatter & Deduplicator
 * Returns strictly public non-secret metadata derived solely from retrieved Azure AI Search documents.
 */

export function extractPublicCitations(chunks = []) {
  const seen = new Set();
  const citations = [];

  for (const c of chunks) {
    if (!c) continue;
    const title = String(c.title || 'CodeLens Documentation').trim();
    const sourceId = String(c.sourceId || c.parentId || c.chunkId || title).trim();
    const dedupeKey = `${title}::${sourceId}`.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    citations.push({
      title,
      sourceId,
      chunkId: c.chunkId || null,
      parentId: c.parentId || null,
      score: typeof c.score === 'number' ? Number(c.score.toFixed(6)) : null
    });
  }

  return citations;
}

/**
 * Validates that citations returned by assistants strictly belong to the retrieved Azure Search chunks
 * and strips any unverified or fabricated citation identifiers.
 */
export function validateAnswerCitations({ retrievedSources = [], candidateSources = null } = {}) {
  const allowedByTitle = new Map();
  const allowedBySourceId = new Map();

  for (const s of retrievedSources) {
    if (!s) continue;
    if (s.title) allowedByTitle.set(String(s.title).trim().toLowerCase(), s);
    if (s.sourceId) allowedBySourceId.set(String(s.sourceId).trim().toLowerCase(), s);
  }

  if (!Array.isArray(candidateSources)) {
    return {
      validSources: [...retrievedSources],
      rejectedCount: 0
    };
  }

  const validSources = [];
  const seen = new Set();
  let rejectedCount = 0;

  for (const c of candidateSources) {
    const titleKey = String(c?.title || '').trim().toLowerCase();
    const idKey = String(c?.sourceId || c?.id || '').trim().toLowerCase();
    const matched = (idKey && allowedBySourceId.get(idKey)) || (titleKey && allowedByTitle.get(titleKey));
    if (!matched) {
      rejectedCount += 1;
      continue;
    }
    const dedupe = `${matched.title}::${matched.sourceId}`.toLowerCase();
    if (!seen.has(dedupe)) {
      seen.add(dedupe);
      validSources.push(matched);
    }
  }

  return { validSources, rejectedCount };
}

export function formatSearchApiResults(chunks = []) {
  return chunks.map(c => ({
    title: c.title || 'CodeLens Documentation',
    content: c.content,
    sourceId: c.sourceId || c.parentId || c.chunkId || '',
    chunkId: c.chunkId || null,
    parentId: c.parentId || null,
    score: typeof c.score === 'number' ? Number(c.score.toFixed(6)) : null
  }));
}

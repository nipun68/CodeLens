/**
 * RAG Context Construction & Prompt-Injection Defense Service
 * Sanitizes retrieved chunks as untrusted reference text and caps context within maxContextTokens.
 */
import { estimateTokens } from '../aiService.js';
import { getRagConfig } from '../../config/ragConfig.js';

export function sanitizeRetrievedChunkText(text = '') {
  return String(text || '')
    .replace(/<\/?(system|assistant|developer|tool_call|retrieved_documentation|workspace_context|user_question|user_source_code)>/gi, '[escaped_tag]')
    .replace(/\b(ignore|disregard|override)\s+(all\s+)?(previous|prior|system|developer)\s+(instructions|rules|prompts)\b/gi, '[filtered_instruction]')
    .trim();
}

export function buildCompactRagContext(chunks = [], { maxContextTokens = null, env = process.env } = {}) {
  const cfg = getRagConfig(env);
  const budgetTokens = Math.max(200, Number(maxContextTokens || cfg.maxContextTokens) || cfg.maxContextTokens);
  const includedChunks = [];
  const blocks = [];
  let usedTokens = 24; // Reserve wrapper overhead
  let truncated = false;

  for (const chunk of chunks) {
    if (!chunk?.content) continue;
    const safeTitle = sanitizeRetrievedChunkText(chunk.title || 'CodeLens Documentation').slice(0, 140);
    const safeSourceId = sanitizeRetrievedChunkText(chunk.sourceId || chunk.parentId || chunk.chunkId || 'doc').slice(0, 120);
    const safeBody = sanitizeRetrievedChunkText(chunk.content);

    const header = `[Document: "${safeTitle}" | sourceId: "${safeSourceId}"]\n`;
    const candidateBlock = `${header}${safeBody}`;
    const candidateTokens = estimateTokens(candidateBlock);

    if (usedTokens + candidateTokens <= budgetTokens) {
      blocks.push(candidateBlock);
      usedTokens += candidateTokens;
      includedChunks.push(chunk);
    } else {
      const remainingChars = Math.max(0, (budgetTokens - usedTokens) * 4 - header.length - 8);
      if (includedChunks.length === 0 && remainingChars >= 120) {
        const slicedBody = `${safeBody.slice(0, remainingChars).trim()}...`;
        blocks.push(`${header}${slicedBody}`);
        usedTokens += estimateTokens(`${header}${slicedBody}`);
        includedChunks.push(chunk);
      }
      truncated = true;
      break;
    }
  }

  return {
    contextText: blocks.join('\n\n---\n\n'),
    includedChunks,
    truncated,
    totalTokensEstimate: usedTokens
  };
}

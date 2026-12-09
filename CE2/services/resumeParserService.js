import path from 'node:path';
import { createHash } from 'node:crypto';

export const DEFAULT_MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB
export const DEFAULT_MAX_RESUME_PAGES = 12;
export const MAX_EXTRACTED_CHARS = 32000;
export const MAX_PROMPT_RESUME_CHARS = 14000;
const MAX_ZIP_ENTRIES = 80;
const MAX_DOCX_XML_BYTES = 2 * 1024 * 1024; // 2 MB decompressed XML ceiling

const PDF_MIMES = new Set(['application/pdf', 'application/octet-stream', '']);
const DOCX_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/zip',
  'application/x-zip-compressed',
  'application/octet-stream',
  ''
]);

const fail = (status, message, code = 'INVALID_RESUME') => Object.assign(new Error(message), { status, code, expose: true });

export function getResumeLimits(env = process.env) {
  const bytes = Number(env.RESUME_MAX_BYTES);
  const pages = Number(env.RESUME_MAX_PAGES);
  return {
    maxBytes: Number.isFinite(bytes) && bytes >= 65536 && bytes <= 20 * 1024 * 1024 ? Math.floor(bytes) : DEFAULT_MAX_RESUME_BYTES,
    maxPages: Number.isFinite(pages) && pages >= 1 && pages <= 30 ? Math.floor(pages) : DEFAULT_MAX_RESUME_PAGES
  };
}

export function sanitizeResumeFileName(rawName = 'resume.pdf', expectedExt = 'pdf') {
  const base = path.basename(String(rawName || '').trim() || `resume.${expectedExt}`)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  return (base || `resume.${expectedExt}`).slice(0, 120);
}

export function detectResumeSignature(buffer, declaredMime = '', rawFileName = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    throw fail(400, 'Resume file is empty or unreadable.');
  }
  const mime = String(declaredMime || '').split(';')[0].trim().toLowerCase();
  const ext = path.extname(String(rawFileName || '')).toLowerCase();

  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    if (!PDF_MIMES.has(mime) || (ext && ext !== '.pdf')) {
      throw fail(400, 'File extension or MIME type does not match its PDF signature.');
    }
    return 'pdf';
  }
  if (buffer[0] === 0x50 && buffer[1] === 0x4B && buffer[2] === 0x03 && buffer[3] === 0x04) {
    if (!DOCX_MIMES.has(mime) || (ext && ext !== '.docx')) {
      throw fail(400, 'File extension or MIME type does not match its DOCX archive signature.');
    }
    return 'docx';
  }
  throw fail(400, 'Unsupported resume format. Upload an authentic PDF or DOCX document.');
}

async function extractPdfText(buffer, maxPages) {
  const { getDocumentProxy, extractText } = await import('unpdf');
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer), { isEvalSupported: false, verbosity: 0 });
  } catch {
    throw fail(400, 'Could not open PDF document. Upload an unencrypted, valid PDF.');
  }
  if (!pdf?.numPages || pdf.numPages < 1) {
    throw fail(400, 'PDF contains no readable pages.');
  }
  if (pdf.numPages > maxPages) {
    throw fail(400, `PDF exceeds the ${maxPages}-page resume limit.`);
  }
  try {
    const res = await Promise.race([
      extractText(pdf, { mergePages: true }),
      new Promise((_, reject) => setTimeout(() => reject(fail(408, 'Resume parsing timed out.')), 10000))
    ]);
    return String(res?.text || '');
  } catch (err) {
    if (err?.status) throw err;
    throw fail(400, 'Failed to extract text from PDF document.');
  } finally {
    try { await pdf.destroy?.(); } catch {}
  }
}

function unescapeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => {
      const n = Number(d);
      return Number.isInteger(n) && n >= 32 && n <= 0x10FFFF ? String.fromCodePoint(n) : '';
    })
    .replace(/&amp;/g, '&');
}

function xmlWordRunsToText(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw fail(400, 'Malformed DOCX XML declaration rejected.');
  }
  const normalized = xml
    .replace(/<\/w:p\b[^>]*>/g, '\n')
    .replace(/<w:br\b[^>]*\/?>/g, '\n')
    .replace(/<w:tab\b[^>]*\/?>/g, ' ');
  const parts = [];
  const runRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
  let match;
  let lastBreak = 0;
  // Preserve paragraph newlines while keeping text extraction tag-safe
  const tokenRe = /(<w:t\b[^>]*>[\s\S]*?<\/w:t>|\n)/g;
  while ((match = tokenRe.exec(normalized)) !== null) {
    const token = match[0];
    if (token === '\n') {
      if (parts.length > lastBreak) {
        parts.push('\n');
        lastBreak = parts.length;
      }
      continue;
    }
    const inner = token.replace(runRe, '$1');
    if (inner) parts.push(unescapeXmlEntities(inner));
  }
  return parts.join(' ').replace(/[ \t]*\n[ \t]*/g, '\n');
}

async function extractDocxText(buffer) {
  const yauzlMod = await import('yauzl');
  const yauzl = yauzlMod.default || yauzlMod;

  const zipFile = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err) return reject(fail(400, 'Malformed DOCX archive.'));
      resolve(zip);
    });
  });

  const targetXmls = new Map();
  let entriesSeen = 0;
  let totalInflated = 0;

  try {
    await new Promise((resolve, reject) => {
      let done = false;
      const abortWith = err => {
        if (done) return;
        done = true;
        try { zipFile.close(); } catch {}
        reject(err);
      };

      zipFile.on('error', () => abortWith(fail(400, 'Corrupt DOCX archive.')));
      zipFile.on('end', () => {
        if (!done) { done = true; resolve(); }
      });

      zipFile.on('entry', entry => {
        entriesSeen += 1;
        if (entriesSeen > MAX_ZIP_ENTRIES) {
          return abortWith(fail(400, 'DOCX contains too many archive entries.'));
        }
        const name = entry.fileName || '';
        if (name.includes('..') || name.startsWith('/') || name.includes('\\')) {
          return abortWith(fail(400, 'Unsafe file path inside DOCX archive.'));
        }
        if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
          return abortWith(fail(400, 'Encrypted DOCX archives are not supported.'));
        }
        if (entry.uncompressedSize > MAX_DOCX_XML_BYTES || totalInflated + entry.uncompressedSize > MAX_DOCX_XML_BYTES) {
          return abortWith(fail(400, 'DOCX content exceeds safe decompression bounds.'));
        }

        const isWordXml = name === 'word/document.xml' || /^word\/(header|footer)\d*\.xml$/.test(name);
        if (!isWordXml) {
          zipFile.readEntry();
          return;
        }

        zipFile.openReadStream(entry, (err, stream) => {
          if (err || !stream) return abortWith(fail(400, 'Unable to read DOCX XML stream.'));
          const chunks = [];
          let entryBytes = 0;
          stream.on('data', chunk => {
            entryBytes += chunk.length;
            totalInflated += chunk.length;
            if (entryBytes > MAX_DOCX_XML_BYTES || totalInflated > MAX_DOCX_XML_BYTES) {
              stream.destroy();
              abortWith(fail(400, 'DOCX decompression size limit exceeded.'));
              return;
            }
            chunks.push(chunk);
          });
          stream.on('error', () => abortWith(fail(400, 'Error reading compressed DOCX content.')));
          stream.on('end', () => {
            if (!done) {
              targetXmls.set(name, Buffer.concat(chunks).toString('utf8'));
              zipFile.readEntry();
            }
          });
        });
      });

      zipFile.readEntry();
    });
  } finally {
    try { zipFile.close(); } catch {}
  }

  if (!targetXmls.has('word/document.xml')) {
    throw fail(400, 'DOCX document body (word/document.xml) is missing.');
  }

  const ordered = ['word/document.xml', ...[...targetXmls.keys()].filter(k => k !== 'word/document.xml').sort()];
  return ordered.map(k => xmlWordRunsToText(targetXmls.get(k))).join('\n');
}

export function redactResumePii(raw = '') {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]')
    .replace(/(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in|github\.com)\/[^\s|,;)]+/gi, '[profile-link]')
    .replace(/(?:\+?\d[\d\s\-()]{7,}\d)/g, m => (m.replace(/\D/g, '').length >= 10 ? '[phone]' : m))
    .replace(/\b(?:DOB|Date of Birth)\s*[:\-]?\s*[^\n,;]{3,24}/gi, 'DOB: [redacted]')
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, '[id-redacted]')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function parseResumeBuffer({ buffer, mimeType = '', fileName = 'resume.pdf', env = process.env }) {
  const { maxBytes, maxPages } = getResumeLimits(env);
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw fail(400, 'Select a PDF or DOCX resume file to upload.');
  }
  if (buffer.length > maxBytes) {
    throw fail(400, `Resume exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB upload limit.`);
  }

  const fileType = detectResumeSignature(buffer, mimeType, fileName);
  const safeFileName = sanitizeResumeFileName(fileName, fileType);
  const fileSha256 = createHash('sha256').update(buffer).digest('hex');

  const rawText = fileType === 'pdf'
    ? await extractPdfText(buffer, maxPages)
    : await extractDocxText(buffer);

  const normalized = redactResumePii(rawText).slice(0, MAX_EXTRACTED_CHARS);
  if (normalized.replace(/\s+/g, '').length < 40) {
    throw fail(400, 'Resume contains too little selectable text. Upload a text-based PDF or DOCX.');
  }

  return {
    fileType,
    fileName: safeFileName,
    fileSizeBytes: buffer.length,
    fileSha256,
    redactedText: normalized,
    promptText: normalized.slice(0, MAX_PROMPT_RESUME_CHARS)
  };
}

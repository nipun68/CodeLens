#!/usr/bin/env node
/**
 * Read-only Azure AI Search index & chunking audit CLI.
 * Usage:
 *   node scripts/audit-rag-index.js
 */
import dotenv from 'dotenv';
import { auditRagIndex } from '../server/services/rag/index.js';

dotenv.config();

async function main() {
  const report = await auditRagIndex({
    expectedRecords: Number(process.env.RAG_EXPECTED_RECORD_COUNT || 32)
  });

  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exitCode = 1;
  }
}

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: err.message, code: err.code || 'AUDIT_FAILED' }));
  process.exit(1);
});

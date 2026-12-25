import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git']);
const IGNORED_FILES = new Set(['package-lock.json', 'scripts/check-no-ai.mjs']);
const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.pdf',
  '.woff',
  '.woff2',
]);

const FORBIDDEN_PATH_RE =
  /(^|\/)(modules\/ai|routes\/ai|features\/ai|ai-guardrails|ai-eval|ai-reembed|0005_ai[^/]*|\.agents\/reference\/ai\.md)(\/|$)/i;

const FORBIDDEN_TERM_RE =
  /\b(langchain|gemini|huggingface|hugging_face|pgvector|AI_ENABLED|ai_venue_documents|ai_venue_chunks|embedding_model|BookingAssistant|VenueQa|OwnerKnowledge)\b|ai\.md/i;

const WORD_AI_RE = /\b(AI|assistant)\b/i;

const BENIGN_LINE_ALLOWLIST = [
  { file: 'README.md', match: 'Working With an AI Coding Agent' },
  { file: 'README.md', match: 'npm run check:no-ai' },
  { file: 'FILETREE.md', match: 'AI agent handoff guide' },
  { file: 'FILETREE.md', match: 'check-no-ai.mjs' },
  { file: 'AGENTS.md', match: 'npm run check:no-ai' },
  { file: 'LOG.md', match: 'check:no-ai' },
  { file: '.agents/plans/split-hours.md', match: 'npm run check:no-ai' },
  { file: 'package.json', match: '"check:no-ai": "node scripts/check-no-ai.mjs"' },
  { file: '.agents/skills/frontend-design/SKILL.md', match: 'AI-generated' },
];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (IGNORED_DIRS.has(entry)) continue;
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function isAllowlisted(relPath, line) {
  return BENIGN_LINE_ALLOWLIST.some(
    (entry) => entry.file === relPath && line.includes(entry.match),
  );
}

const violations = [];
for (const fullPath of walk(ROOT)) {
  const relPath = relative(ROOT, fullPath).replace(/\\/g, '/');
  if (relPath === 'server/.env' || relPath.endsWith('/.env') || relPath === '.env') continue;
  if (IGNORED_FILES.has(relPath)) continue;

  if (FORBIDDEN_PATH_RE.test(relPath)) {
    violations.push(`${relPath}: forbidden AI path`);
    continue;
  }

  if (BINARY_EXTS.has(extname(relPath).toLowerCase())) continue;

  const content = readFileSync(fullPath, 'utf8');
  if (relPath.endsWith('package.json')) {
    if (/@langchain\/|@huggingface\//.test(content)) {
      violations.push(`${relPath}: forbidden AI dependency`);
    }
  }

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (FORBIDDEN_TERM_RE.test(line)) {
      violations.push(`${relPath}:${i + 1}: forbidden term -> ${line.trim()}`);
      continue;
    }
    if (WORD_AI_RE.test(line) && !isAllowlisted(relPath, line)) {
      violations.push(`${relPath}:${i + 1}: unexpected AI/assistant reference -> ${line.trim()}`);
    }
  }
}

if (violations.length > 0) {
  console.error('[check:no-ai] FAIL:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log('[check:no-ai] PASS: no AI files, dependencies, or unallowlisted terms found.');

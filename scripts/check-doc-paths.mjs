#!/usr/bin/env node
/**
 * check-doc-paths.mjs — verifies that every file path cited in the agent documentation exists.
 *
 * Citations are inline code spans (`src/server.js`, `src/db.js:1-4`) and relative Markdown links
 * ([text](./specs/foo.md)). Code spans are resolved from the repository root; links are resolved
 * from the directory of the document that contains them.
 *
 * Usage:
 *   node scripts/check-doc-paths.mjs            # summary + problems
 *   node scripts/check-doc-paths.mjs --verbose  # every citation with its status
 *
 * Exit code 1 if any cited path is missing, if a document cites suspiciously few paths, or if a
 * document does not exist.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const VERBOSE = process.argv.includes('--verbose');
const MIN_CITATIONS = 5;

/** File extensions that are treated as citable repo paths. */
const ALLOWED_EXT = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'json', 'md', 'yml', 'yaml',
  'html', 'css', 'conf', 'sql', 'txt', 'sh', 'lock',
]);

/** Files referenced by name that have no extension. */
const NO_EXT = new Set(['Dockerfile', 'Makefile', '.gitignore', '.dockerignore', 'LICENSE']);

/** Build output: must exist to be cited, but is produced by a command rather than committed. */
const GENERATED = new Set(['public/js/player.js']);

/** Created at runtime, never committed — cited for orientation, not checked on disk. */
const RUNTIME = new Set(['data/app.db']);

/** Tokens that look path-ish but are not repository paths. */
const NON_PATH = new Set(['hls.js', '.env', ':memory:', 'node_modules']);

const CODE_SPAN = /`([^`\n]+)`/g;
const MD_LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Strip decoration from a raw token; return null when it cannot be a repo path. */
function normalize(raw) {
  let token = raw.trim();

  // "src/server.js:12" or "src/server.js:12-24" -> "src/server.js"
  token = token.replace(/:\d+(?:-\d+)?$/, '');
  token = token.replace(/[.,;:]+$/, '');
  token = token.replace(/\\/g, '/');

  if (!token) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) return null; // http(s)://, file://
  if (token.startsWith('mailto:')) return null;
  if (/\s/.test(token)) return null;                        // commands, "GET /api/x"
  if (/[*?{}<>$|"'`]/.test(token)) return null;             // globs, placeholders, JSON blobs
  if (token.startsWith('/')) return null;                   // absolute paths and API routes
  if (token.startsWith('-')) return null;                   // CLI flags

  return token;
}

/** Decide whether a normalized token is meant to be a repo path. */
function classify(token) {
  if (!token) return null;
  if (GENERATED.has(token) || RUNTIME.has(token) || NON_PATH.has(token)) return 'special';

  const base = token.split('/').pop();
  if (!base) return null;
  if (NO_EXT.has(base)) return 'path';

  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  if (ALLOWED_EXT.has(ext)) return 'path';

  return null;
}

function collectDocs() {
  const docs = ['AGENTS.md', 'docs/spec.md'];
  const specsDir = join(ROOT, 'docs', 'specs');
  if (existsSync(specsDir)) {
    for (const name of readdirSync(specsDir).sort()) {
      if (name.endsWith('.md')) docs.push(`docs/specs/${name}`);
    }
  }
  return docs;
}

function extract(text, re) {
  const out = [];
  for (const match of text.matchAll(re)) {
    out.push({ raw: match[1], line: lineOf(text, match.index) });
  }
  return out;
}

const RESULT = { ok: 'ok', missing: 'MISSING', generated: 'generated', pending: 'generated-pending', runtime: 'runtime', nonpath: 'non-path' };

function checkPath(docRel, token, kind) {
  if (NON_PATH.has(token)) return { status: RESULT.nonpath };

  if (GENERATED.has(token)) {
    const abs = join(ROOT, token);
    return { status: existsSync(abs) ? RESULT.generated : RESULT.pending };
  }

  if (RUNTIME.has(token)) return { status: RESULT.runtime };

  // Code spans resolve from the repo root; links resolve from the document's own directory first.
  const candidates = kind === 'link'
    ? [join(ROOT, dirname(docRel), token), join(ROOT, token)]
    : [join(ROOT, token)];

  for (const abs of candidates) {
    if (existsSync(abs)) return { status: RESULT.ok, abs };
  }
  return { status: RESULT.missing, tried: candidates };
}

function main() {
  const docs = collectDocs();
  const problems = [];
  const totals = { checked: 0, ok: 0, missing: 0, generated: 0, pending: 0, runtime: 0, nonpath: 0, ignored: 0 };

  console.log(`check-doc-paths — ${docs.length} document(s) under ${ROOT}${sep}`);
  console.log('');

  for (const docRel of docs) {
    const abs = join(ROOT, docRel);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      problems.push(`${docRel}: document not found`);
      console.log(`${docRel}\n  MISSING DOCUMENT\n`);
      continue;
    }

    const text = readFileSync(abs, 'utf8');
    const citations = [
      ...extract(text, CODE_SPAN).map(c => ({ ...c, kind: 'span' })),
      ...extract(text, MD_LINK).map(c => ({ ...c, kind: 'link' })),
    ];

    const seen = new Set();
    const rows = [];
    for (const { raw, line, kind } of citations) {
      const token = normalize(raw);
      if (!classify(token)) { totals.ignored++; continue; }
      const key = `${kind}:${token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const result = checkPath(docRel, token, kind);
      rows.push({ token, line, kind, ...result });
    }

    // Guard against a parser regression that silently finds nothing.
    const citable = rows.filter(r => r.status !== RESULT.nonpath);
    if (citable.length < MIN_CITATIONS) {
      problems.push(`${docRel}: only ${citable.length} citation(s) found (expected at least ${MIN_CITATIONS})`);
    }

    const counts = { ok: 0, missing: 0, generated: 0, pending: 0, runtime: 0 };
    for (const row of rows) {
      if (row.status === RESULT.nonpath) { totals.nonpath++; continue; }
      totals.checked++;
      counts[row.status] = (counts[row.status] ?? 0) + 1;
      if (row.status === RESULT.missing) {
        totals.missing++;
        problems.push(`${docRel}:${row.line}  ${row.token}  — does not exist`);
      } else if (row.status === RESULT.ok) totals.ok++;
      else if (row.status === RESULT.generated) totals.generated++;
      else if (row.status === RESULT.pending) totals.pending++;
      else if (row.status === RESULT.runtime) totals.runtime++;
    }

    const summary = `${counts.ok} ok, ${counts.missing} missing`;
    const extras = [
      counts.generated ? `${counts.generated} generated` : '',
      counts.pending ? `${counts.pending} generated-pending` : '',
      counts.runtime ? `${counts.runtime} runtime` : '',
    ].filter(Boolean).join(', ');

    console.log(`${docRel}`);
    console.log(`  ${summary}${extras ? `, ${extras}` : ''}`);
    for (const row of rows) {
      if (row.status === RESULT.nonpath) continue;
      if (!VERBOSE && row.status === RESULT.ok) continue;
      const label = row.status.padEnd(17);
      const note = row.status === RESULT.pending ? '  (run npm run build:client)' : '';
      console.log(`  ${label} L${String(row.line).padEnd(5)} ${row.token}${note}`);
    }
    console.log('');
  }

  const skipped = totals.nonpath;
  console.log('─'.repeat(64));
  console.log(`checked ${totals.checked} unique citation(s): ${totals.ok} exist, ${totals.missing} missing, ` +
    `${totals.generated} generated, ${totals.runtime} runtime, ${skipped} non-path token(s) ignored, ` +
    `${totals.ignored} other code span(s) not path-like`);

  if (problems.length > 0) {
    console.log('');
    for (const p of problems) console.log(`✗ ${p}`);
    console.log('');
    console.log(`FAILED — ${problems.length} problem(s)`);
    process.exit(1);
  }

  console.log('');
  console.log('OK — every cited path exists');
}

main();

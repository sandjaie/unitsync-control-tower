#!/usr/bin/env node
/**
 * File: scripts/pre-commit/check-header-consumers.mjs
 * Purpose: Enforce that source-file `Consumers:` headers tell the truth
 *   (UCT-10). For every backend/src + cli/src TS/TSX file it computes the ACTUAL importers
 *   from relative import statements, then requires:
 *     1. every actual importer appears (as a src-relative path) in the
 *        Consumers text, and
 *     2. every src-path-looking token in the Consumers text is an actual
 *        importer (no stale named consumers).
 *   Free-text context is allowed around the paths. A `(many)` marker skips
 *   check 1 for hub modules imported nearly everywhere; entry points with no
 *   importers pass check 1 vacuously.
 * Consumers: .pre-commit-config.yaml.
 * Feature: UnitSync control tower agent guardrails.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname, relative, resolve, sep } from 'node:path';

const ROOT = resolve('.');
// Hook tests exercise the checker against an isolated legacy src/ fixture.
// The real repository uses repo-relative backend/src and cli/src paths.
const legacySourceRoot =
  existsSync(resolve('src')) &&
  !existsSync(resolve('backend/src')) &&
  !existsSync(resolve('cli/src'));
const SOURCE_ROOTS = legacySourceRoot
  ? [resolve('src')]
  : [resolve('backend/src'), resolve('cli/src')];
const KEY_ROOT = legacySourceRoot ? resolve('src') : ROOT;

// Dirent-based walk: lstat semantics, so symlinks are never followed (no
// cycles, no walking outside the repo).
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.isFile() && /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const files = SOURCE_ROOTS.flatMap(walk);
const fileKeys = new Set(files.map((f) => relative(KEY_ROOT, f).split(sep).join('/')));

// importee (src-relative, posix) -> Set of importer src-relative paths.
// Limitation: only static relative `from '…'` imports count; dynamic import()
// and bare side-effect imports would be invisible (none exist in src/ today).
const importers = new Map();
const IMPORT_RE = /from\s+['"](\.{1,2}\/[^'"]+)['"]/g;

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(IMPORT_RE)) {
    const base = match[1].replace(/\.js$/, '');
    const baseKey = relative(KEY_ROOT, resolve(dirname(file), base)).split(sep).join('/');
    const key = fileKeys.has(`${baseKey}.tsx`) ? `${baseKey}.tsx` : `${baseKey}.ts`;
    if (!importers.has(key)) importers.set(key, new Set());
    importers.get(key).add(relative(KEY_ROOT, file).split(sep).join('/'));
  }
}

/** The Consumers: header text (may wrap onto continuation lines). Capture
 * ends at the next header field OR the end of the comment, so a header with
 * Consumers: as its last field is still checked, never silently skipped. */
function consumersText(text) {
  const match = text.match(/^ \* Consumers:([\s\S]*?)(?:^ \* [A-Z][a-z]+:|\*\/)/m);
  return match ? match[1].replace(/^ \*/gm, ' ').replace(/\s+/g, ' ').trim() : null;
}

const PATHISH = /[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.tsx?\b/g;

if (process.argv.includes('--fix')) {
  for (const file of files) {
    const key = relative(KEY_ROOT, file).split(sep).join('/');
    const actual = [...(importers.get(key) ?? [])].sort();
    const value = actual.length > 0 ? actual.join(', ') : '(none)';
    const text = readFileSync(file, 'utf8');
    writeFileSync(
      file,
      text.replace(/^ \* Consumers:[\s\S]*?^ \* Feature:/m, ` * Consumers: ${value}\n * Feature:`),
    );
  }
  process.exit(0);
}

let failed = false;
const complaints = [];

for (const file of files) {
  const key = relative(KEY_ROOT, file).split(sep).join('/');
  const text = readFileSync(file, 'utf8');
  const consumers = consumersText(text);
  if (consumers === null) continue; // header presence is check-source-headers' job

  const actual = [...(importers.get(key) ?? [])].sort();
  const named = [...consumers.matchAll(PATHISH)].map((m) => m[0]);

  if (!consumers.includes('(many)')) {
    for (const importer of actual) {
      // Exact token match — a longer named path must not vouch for a shorter
      // actual importer (e.g. 'cli/index.ts' must not satisfy 'index.ts').
      if (!named.includes(importer)) {
        complaints.push(`${key}: Consumers header omits actual importer '${importer}'`);
        failed = true;
      }
    }
  }
  for (const token of named) {
    if (!actual.includes(token)) {
      complaints.push(`${key}: Consumers header names '${token}', which does not import it`);
      failed = true;
    }
  }
}

if (failed) {
  console.error(complaints.join('\n'));
  console.error(
    '\nConsumers: headers must match the real importers (src-relative paths). ' +
      "Use '(many)' for hub modules imported nearly everywhere.",
  );
  process.exit(1);
}

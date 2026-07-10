#!/usr/bin/env node
/**
 * File: scripts/verify-install.mjs
 * Purpose: Reproduce the exact way a real consumer installs `uct` — a
 *   pre-built `.tgz` attached to the GitHub Release (`npm pack`, then
 *   `npm install -g <tgz>`) — NOT `npm install -g github:owner/repo#tag`.
 *   The git-dependency install path was confirmed (2026-07-06, see
 *   docs/GAP-REGISTER.md UCT-7 addendum) to reliably fail: it re-resolves
 *   and re-extracts the full ~300-file dependency tree from scratch in
 *   parallel on every install, which races in npm's own tar extraction
 *   (a scope directory like node_modules/@smithy isn't guaranteed to exist
 *   before a sibling package's extraction into it starts). A packed tarball
 *   installs like a normal registry package — one pre-resolved archive, no
 *   git-dependency machinery — and does not hit this. This script proves
 *   that path stays healthy: pack the current tree, assert the tarball
 *   contains ONLY the built output (a reverted/missing `"files"` field in
 *   package.json would otherwise leak this PRIVATE repo's tests/docs/config
 *   into every release artifact — confirmed reachable by reviewer testing),
 *   install the tarball into a scratch global prefix, and assert the built
 *   CLI actually runs.
 * Consumers: package.json (`verify:install`), .github/workflows/ci.yml,
 *   the release-this skill (post-tag install check).
 * Feature: UnitSync control tower — release install guardrail.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'uct-verify-install-'));
const packDir = join(scratch, 'pack');
const prefix = join(scratch, 'prefix');
const cache = join(scratch, 'cache');

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

// Every file this repo's package.json "files" allowlist should let into the
// tarball, plus npm's own always-included files. Anything else packed is a
// leak: a reverted/missing "files" field falls back to npm's .gitignore-based
// default, which would ship the ENTIRE tree — including tests/, docs/, and
// anything gitignored-but-locally-present like .claude/settings.local.json —
// into every release artifact of this PRIVATE repo.
const ALLOWED_PACKED_PATTERNS = [
  /^dist\/(?:backend|cli)\//,
  /^package\.json$/,
  /^README\.md$/,
  /^LICENSE(\..*)?$/,
];

try {
  console.log(`Packing the current tree into ${packDir}...`);
  execFileSync('mkdir', ['-p', packDir, prefix, cache]);
  const packOutput = execFileSync(
    'npm',
    ['pack', '--pack-destination', packDir, '--json'],
    { cwd: root, encoding: 'utf8' },
  );
  const [{ filename, files }] = JSON.parse(packOutput);
  const tarball = join(packDir, filename);

  console.log('Checking the tarball only contains the built output (no source/tests/config leaked)...');
  const unexpected = files
    .map((f) => f.path)
    .filter((path) => !ALLOWED_PACKED_PATTERNS.some((re) => re.test(path)));
  if (unexpected.length > 0) {
    throw new Error(
      `Tarball packs ${unexpected.length} file(s) outside the expected dist/backend + dist/cli ` +
        `+package.json+README allowlist — the "files" field in package.json ` +
        `may be missing/reverted, which would leak repo contents into every ` +
        `release: ${unexpected.slice(0, 10).join(', ')}${unexpected.length > 10 ? ', ...' : ''}`,
    );
  }
  console.log(`OK — tarball packs exactly ${files.length} allowed file(s).`);

  console.log(`Installing the packed tarball globally into a scratch prefix (the real consumer path)...`);
  run('npm', ['install', '-g', tarball, `--prefix=${prefix}`, `--cache=${cache}`]);

  console.log('Running the built CLI...');
  const binDir = join(prefix, 'bin');
  const bins = readdirSync(binDir);
  if (!bins.includes('uct')) {
    throw new Error(`Expected a 'uct' binary in ${binDir}, found: ${bins.join(', ')}`);
  }
  const output = execFileSync(join(binDir, 'uct'), ['--version'], {
    encoding: 'utf8',
  }).trim();

  if (!/^\d+\.\d+\.\d+/.test(output)) {
    throw new Error(`Expected a semver version on stdout, got: ${JSON.stringify(output)}`);
  }
  console.log(`OK — packed, installed globally from the tarball, and ran cleanly (reported version ${output}).`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

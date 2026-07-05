#!/usr/bin/env node
/**
 * File: scripts/verify-install.mjs
 * Purpose: Reproduce the exact install path a real consumer uses —
 *   `npm install -g github:<owner>/<repo>#<ref>` — which npm builds via an
 *   OMIT-DEV rebuild before running `prepare`. `npm ci`/`npm install` in this
 *   repo (and thus CI's normal job) always include devDependencies, so they
 *   never exercise this path; a `prepare` script that only works with
 *   devDependencies present (e.g. the build toolchain in devDependencies)
 *   passes every local/CI check yet breaks for every real consumer.
 *   Copies the git-tracked tree (mirrors what a fresh clone contains — no
 *   node_modules, no dist/) into a scratch dir, runs
 *   `npm install --omit=dev` there (triggers `prepare` under the same
 *   dependency-availability constraints as the real -g git-install rebuild),
 *   then asserts the built CLI actually runs.
 * Consumers: package.json (`verify:install`), .github/workflows/ci.yml,
 *   skills/release-this (post-tag install check).
 * Feature: UnitSync control tower — release install guardrail.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'uct-verify-install-'));

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

try {
  console.log(`Copying the git-tracked tree into ${scratch} (no node_modules, no dist/)...`);
  run('git', ['-C', root, 'checkout-index', '-a', '-f', `--prefix=${scratch}/`]);

  console.log('Installing with --omit=dev (the exact constraint a global git install applies)...');
  run('npm', ['install', '--omit=dev'], { cwd: scratch });

  console.log('Running the built CLI...');
  const output = execFileSync('node', ['dist/index.js', '--version'], {
    cwd: scratch,
    encoding: 'utf8',
  }).trim();

  if (!/^\d+\.\d+\.\d+/.test(output)) {
    throw new Error(`Expected a semver version on stdout, got: ${JSON.stringify(output)}`);
  }
  console.log(`OK — built and ran cleanly with devDependencies omitted (reported version ${output}).`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

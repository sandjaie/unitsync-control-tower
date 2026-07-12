import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sourceRefToBuildEnv } from '../backend/src/build/deployment-env.js';

const IDENTITY_FIXTURE = fileURLToPath(new URL('./fixtures/deployment-identity.mjs', import.meta.url));

function gitFixture(branch = 'feature/x', tag?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'uct-depenv-'));
  const run = (args: string[]) => execFileSync('git', args, { cwd: dir });
  run(['init', '-q', '-b', branch]);
  run(['config', 'user.email', 't@t']);
  run(['config', 'user.name', 't']);
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(IDENTITY_FIXTURE, join(dir, 'scripts', 'deployment-identity.mjs'));
  writeFileSync(join(dir, 'f'), '1');
  run(['add', '.']);
  run(['commit', '-qm', 'init']);
  if (tag) run(['tag', tag]);
  return dir;
}

test('derives the canonical non-release version through UnitSync’s own identity module', async () => {
  const root = gitFixture('feature/billing-rbac', 'v2.3.4');
  writeFileSync(join(root, 'f'), '2');
  execFileSync('git', ['commit', '-am', 'next'], { cwd: root });
  const env = await sourceRefToBuildEnv({ kind: 'branch', name: 'feature/billing-rbac', sha: 'unused', label: 'feature/billing-rbac' }, root);
  assert.match(env.UNITSYNC_VERSION, /^2\.3\.4-feature-billing-rbac\.g[0-9a-f]{7}$/);
  assert.equal(env.UNITSYNC_SOURCE_REF, 'feature/billing-rbac');
  assert.match(env.UNITSYNC_COMMIT_SHA, /^[0-9a-f]{7}$/);
});

test('uses a selected release tag as the canonical release identity', async () => {
  const root = gitFixture('master', 'v1.4.0');
  const env = await sourceRefToBuildEnv({ kind: 'release', tag: 'v1.4.0', sha: 'unused', label: 'v1.4.0' }, root);
  assert.equal(env.UNITSYNC_VERSION, '1.4.0');
  assert.equal(env.UNITSYNC_SOURCE_REF, 'v1.4.0');
});

test('strips ambient version and commit values before invoking the UnitSync module', async () => {
  const root = gitFixture('develop', 'v1.0.0');
  writeFileSync(join(root, 'f'), '2');
  execFileSync('git', ['commit', '-am', 'next'], { cwd: root });
  const prior = process.env.UNITSYNC_VERSION;
  process.env.UNITSYNC_VERSION = '9.9.9';
  try {
    const env = await sourceRefToBuildEnv({ kind: 'develop', sha: 'unused', label: 'develop' }, root);
    assert.match(env.UNITSYNC_VERSION, /^1\.0\.0-develop\.g[0-9a-f]{7}$/);
  } finally {
    if (prior === undefined) delete process.env.UNITSYNC_VERSION;
    else process.env.UNITSYNC_VERSION = prior;
  }
});

test('requires the app-owned deployment identity module', async () => {
  await assert.rejects(
    sourceRefToBuildEnv({ kind: 'local', path: '/definitely/not/a/repo' }, '/definitely/not/a/repo'),
    /deployment identity could not be derived/i,
  );
});

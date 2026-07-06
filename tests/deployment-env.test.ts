import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sourceRefToBuildEnv } from '../src/build/deployment-env.js';

/** A throwaway git repo with one commit on branch feature/x; optionally tagged. */
function gitFixture(tag?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'uct-depenv-'));
  const run = (args: string[]) => execFileSync('git', args, { cwd: dir });
  run(['init', '-q', '-b', 'feature/x']);
  run(['config', 'user.email', 't@t']);
  run(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'f'), '1');
  run(['add', '.']);
  run(['commit', '-qm', 'init']);
  if (tag) run(['tag', tag]);
  return dir;
}

test('develop: SOURCE_REF=develop, SHA=ref.sha, VERSION from git describe in root', () => {
  const root = gitFixture('v2.3.4');
  const env = sourceRefToBuildEnv({ kind: 'develop', sha: 'abc123', label: 'develop (tip)' }, root);
  assert.equal(env.UNITSYNC_SOURCE_REF, 'develop');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'abc123');
  assert.equal(env.UNITSYNC_VERSION, 'v2.3.4');
});

test('branch: SOURCE_REF=ref.name (never "detached")', () => {
  const env = sourceRefToBuildEnv(
    { kind: 'branch', name: 'feature/billing-rbac', sha: 'def456', label: 'feature/billing-rbac' },
    gitFixture(),
  );
  assert.equal(env.UNITSYNC_SOURCE_REF, 'feature/billing-rbac');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'def456');
});

test('custom: SOURCE_REF=ref.value', () => {
  const env = sourceRefToBuildEnv({ kind: 'custom', value: 'v1.2.3-rc1', sha: 'aaa', label: 'v1.2.3-rc1' }, gitFixture());
  assert.equal(env.UNITSYNC_SOURCE_REF, 'v1.2.3-rc1');
});

test('release: VERSION is ref.tag directly (no git describe)', () => {
  // Untagged worktree — VERSION must still be the tag, proving release skips git.
  const env = sourceRefToBuildEnv({ kind: 'release', tag: 'v1.4.0', sha: 'bbb', label: 'v1.4.0' }, gitFixture());
  assert.equal(env.UNITSYNC_SOURCE_REF, 'v1.4.0');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'bbb');
  assert.equal(env.UNITSYNC_VERSION, 'v1.4.0');
});

test('untagged repo: git describe fails → VERSION=""', () => {
  const env = sourceRefToBuildEnv({ kind: 'develop', sha: 'ccc', label: 'x' }, gitFixture());
  assert.equal(env.UNITSYNC_VERSION, '');
});

test('local git checkout: derives branch/sha/version from ref.path', () => {
  const root = gitFixture('v9.9.9');
  const env = sourceRefToBuildEnv({ kind: 'local', path: root }, root);
  assert.equal(env.UNITSYNC_SOURCE_REF, 'feature/x');
  assert.match(env.UNITSYNC_COMMIT_SHA, /^[0-9a-f]{40}$/);
  assert.equal(env.UNITSYNC_VERSION, 'v9.9.9');
});

test('local detached HEAD: SOURCE_REF="local" not "HEAD" (stamp slug matches #963 footer)', () => {
  // #963 maps a detached checkout's branch ('HEAD') to 'detached'; we normalize
  // it to 'local'. Either way, slugifying the RAW 'HEAD' → 'head' would diverge
  // from the footer, so SOURCE_REF must never be the literal 'HEAD'.
  const root = gitFixture('v1.0.0');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  execFileSync('git', ['checkout', '-q', head], { cwd: root }); // detach
  const env = sourceRefToBuildEnv({ kind: 'local', path: root }, root);
  assert.equal(env.UNITSYNC_SOURCE_REF, 'local');
  assert.match(env.UNITSYNC_COMMIT_SHA, /^[0-9a-f]{40}$/);
});

test('local non-git path: SOURCE_REF="local", SHA="", VERSION=""', () => {
  const env = sourceRefToBuildEnv({ kind: 'local', path: '/definitely/not/a/repo' }, '/nope');
  assert.equal(env.UNITSYNC_SOURCE_REF, 'local');
  assert.equal(env.UNITSYNC_COMMIT_SHA, '');
  assert.equal(env.UNITSYNC_VERSION, '');
});

test('every kind returns exactly the three keys', () => {
  const env = sourceRefToBuildEnv({ kind: 'develop', sha: 's', label: 'l' }, gitFixture());
  assert.deepEqual(Object.keys(env).sort(), ['UNITSYNC_COMMIT_SHA', 'UNITSYNC_SOURCE_REF', 'UNITSYNC_VERSION']);
});

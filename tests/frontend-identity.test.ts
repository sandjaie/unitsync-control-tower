import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { frontendStampBody } from '../src/build/frontend-identity.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/deployment-identity.mjs', import.meta.url));

/** A fake worktree root with scripts/deployment-identity.mjs present. */
function worktreeWithScript(): string {
  const root = mkdtempSync(join(tmpdir(), 'uct-stamp-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(FIXTURE, join(root, 'scripts', 'deployment-identity.mjs'));
  return root;
}

test('stamp equals #963 deploymentId body for its own test vector', async () => {
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: 'v1.4.0', UNITSYNC_SOURCE_REF: 'feature/billing-rbac', UNITSYNC_COMMIT_SHA: 'abc1234def5678' },
    worktreeWithScript(),
  );
  assert.equal(stamp, '1.4.0+feature-billing-rbac.abc1234');
});

test('develop vector', async () => {
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: 'v0.15.0', UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'f28e0a7abcdef' },
    worktreeWithScript(),
  );
  assert.equal(stamp, '0.15.0+develop.f28e0a7');
});

test('empty version → "dev", slashed ref slugified', async () => {
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: '', UNITSYNC_SOURCE_REF: 'release/1.4.0', UNITSYNC_COMMIT_SHA: '0000000zzz' },
    worktreeWithScript(),
  );
  assert.equal(stamp, 'dev+release-1-4-0.0000000');
});

test('empty SHA → "unknown" sentinel (matches #963, stamp==footer on local non-git)', async () => {
  // #963's deploymentIdentity uses `rawSha ? rawSha.slice(0,7) : 'unknown'`.
  // frontendStampBody must mirror that so the stamp equals the footer when a
  // local non-git deploy yields an empty UNITSYNC_COMMIT_SHA.
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: '', UNITSYNC_SOURCE_REF: 'local', UNITSYNC_COMMIT_SHA: '' },
    worktreeWithScript(),
  );
  assert.equal(stamp, 'dev+local.unknown');
});

test('stamp == #963 deploymentId body (pins the assembly, not just the primitives)', async () => {
  // The other tests assert against slugify/versionFrom + hard-coded strings, so
  // they would NOT catch a change to #963's deploymentId ASSEMBLY (separator,
  // field order, SHA length) that left the primitives intact. This calls the
  // fixture's real deploymentIdentity() — the function #963's vite build invokes
  // — with the same env and asserts our stamp equals its body (minus surface@).
  const root = worktreeWithScript();
  const env = { UNITSYNC_VERSION: 'v1.4.0', UNITSYNC_SOURCE_REF: 'feature/billing-rbac', UNITSYNC_COMMIT_SHA: 'abc1234def5678' };
  const { deploymentIdentity } = (await import(
    pathToFileURL(join(root, 'scripts', 'deployment-identity.mjs')).href
  )) as { deploymentIdentity: (surface: string, cwd?: string) => { deploymentId: string } };

  const saved = { ...process.env };
  try {
    process.env.UNITSYNC_VERSION = env.UNITSYNC_VERSION;
    process.env.UNITSYNC_SOURCE_REF = env.UNITSYNC_SOURCE_REF;
    process.env.UNITSYNC_COMMIT_SHA = env.UNITSYNC_COMMIT_SHA;
    delete process.env.GIT_SHA;
    const footerBody = deploymentIdentity('cac').deploymentId.split('@')[1];
    const stamp = await frontendStampBody(env, root);
    assert.equal(stamp, footerBody);
  } finally {
    for (const k of ['UNITSYNC_VERSION', 'UNITSYNC_SOURCE_REF', 'UNITSYNC_COMMIT_SHA', 'GIT_SHA'] as const) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test('HEAD/empty ref → "detached" slug (matches #963 branch normalization)', async () => {
  // #963's deploymentIdentity maps a 'HEAD'/empty branch to 'detached' BEFORE
  // slugify. frontendStampBody must too, or a `--ref HEAD` custom build would
  // stamp 'head' while the footer shows 'detached'.
  const root = worktreeWithScript();
  const fromHead = await frontendStampBody(
    { UNITSYNC_VERSION: 'v1.0.0', UNITSYNC_SOURCE_REF: 'HEAD', UNITSYNC_COMMIT_SHA: 'abc1234def' },
    root,
  );
  assert.equal(fromHead, '1.0.0+detached.abc1234');
  const fromEmpty = await frontendStampBody(
    { UNITSYNC_VERSION: 'v1.0.0', UNITSYNC_SOURCE_REF: '', UNITSYNC_COMMIT_SHA: 'abc1234def' },
    root,
  );
  assert.equal(fromEmpty, '1.0.0+detached.abc1234');
});

test('pre-#963 worktree (no script) → null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uct-nostamp-'));
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: 'v1.0.0', UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc1234' },
    root,
  );
  assert.equal(stamp, null);
});

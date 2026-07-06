import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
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

test('pre-#963 worktree (no script) → null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uct-nostamp-'));
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: 'v1.0.0', UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc1234' },
    root,
  );
  assert.equal(stamp, null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildEnvFor, installArgsFor } from '../backend/src/build/frontends.js';

test('buildEnvFor merges viteEnv over process.env', () => {
  const env = buildEnvFor({ VITE_API_URL: 'https://api.stg.unitsync.one' }, { PATH: '/usr/bin' });
  assert.equal(env.VITE_API_URL, 'https://api.stg.unitsync.one');
  assert.equal(env.PATH, '/usr/bin'); // base env preserved
});

test('buildEnvFor strips ambient VITE_* not present in viteEnv', () => {
  const env = buildEnvFor(
    { VITE_API_URL: 'new' },
    { PATH: '/usr/bin', VITE_STALE: 'x', VITE_API_URL: 'old' },
  );
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.VITE_API_URL, 'new');
  assert.equal(env.VITE_STALE, undefined);
});

test('buildEnvFor passes non-VITE UNITSYNC_* through; viteEnv wins; ambient VITE_* stripped', () => {
  const extra = { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc1234', UNITSYNC_VERSION: 'v1.4.0' };
  const env = buildEnvFor({ VITE_API_URL: 'https://api' }, { PATH: '/usr/bin', ...extra, VITE_LEAK: 'x' });
  assert.equal(env.UNITSYNC_SOURCE_REF, 'develop');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'abc1234');
  assert.equal(env.UNITSYNC_VERSION, 'v1.4.0');
  assert.equal(env.VITE_API_URL, 'https://api');
  assert.equal(env.VITE_LEAK, undefined);
});

test('buildEnvFor does not mutate its base env', () => {
  const base = { PATH: '/usr/bin', UNITSYNC_SOURCE_REF: 'original' };
  buildEnvFor({ VITE_X: '1' }, { ...base, UNITSYNC_SOURCE_REF: 'branch-x' });
  assert.equal(base.UNITSYNC_SOURCE_REF, 'original');
});

test('installArgsFor uses `ci` when a lockfile exists, `install` otherwise', () => {
  const withLock = mkdtempSync(join(tmpdir(), 'uct-fe-lock-'));
  writeFileSync(join(withLock, 'package-lock.json'), '{}');
  assert.deepEqual(installArgsFor(withLock), ['ci']);

  const noLock = mkdtempSync(join(tmpdir(), 'uct-fe-nolock-'));
  assert.deepEqual(installArgsFor(noLock), ['install']);
});

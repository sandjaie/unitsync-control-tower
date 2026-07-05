import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildEnvFor, installArgsFor } from '../src/build/frontends.js';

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

test('installArgsFor uses `ci` when a lockfile exists, `install` otherwise', () => {
  const withLock = mkdtempSync(join(tmpdir(), 'uct-fe-lock-'));
  writeFileSync(join(withLock, 'package-lock.json'), '{}');
  assert.deepEqual(installArgsFor(withLock), ['ci']);

  const noLock = mkdtempSync(join(tmpdir(), 'uct-fe-nolock-'));
  assert.deepEqual(installArgsFor(noLock), ['install']);
});

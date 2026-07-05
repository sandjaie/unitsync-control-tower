import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvFor } from '../src/build/frontends.js';

test('buildEnvFor merges viteEnv over process.env', () => {
  const env = buildEnvFor({ VITE_API_URL: 'https://api.stg.unitsync.one' }, { PATH: '/usr/bin' });
  assert.equal(env.VITE_API_URL, 'https://api.stg.unitsync.one');
  assert.equal(env.PATH, '/usr/bin'); // base env preserved
});

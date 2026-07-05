import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEnv, frontendApp } from '../src/config/environments.js';

test('staging CAC + Platform frontends are configured; docs is not', () => {
  const env = resolveEnv('staging');
  assert.equal(env.frontends.deployEnabled, true);
  const cac = frontendApp(env, 'cac');
  assert.equal(cac?.bucket, 'us-stg-ap-south-1-s3-cac-gbl-01');
  assert.equal(cac?.distributionId, 'E1QGCHT7WN13S0');
  assert.equal(cac?.viteEnv.VITE_BASE_DOMAIN, 'stg.unitsync.one');
  assert.equal(frontendApp(env, 'platform')?.distributionId, 'E21R0HO9O7DO3R');
  assert.equal(frontendApp(env, 'docs'), undefined);
});

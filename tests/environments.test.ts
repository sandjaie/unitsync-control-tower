import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEnv, frontendApp } from '../backend/src/config/environments.js';

test('staging CAC + Platform frontends are configured', () => {
  const env = resolveEnv('staging');
  assert.equal(env.frontends.deployEnabled, true);
  const cac = frontendApp(env, 'cac');
  assert.equal(cac?.bucket, 'example-stg-ap-south-1-s3-cac-gbl-01');
  assert.equal(cac?.distributionId, 'EEXAMPLECAC');
  assert.equal(cac?.viteEnv.VITE_BASE_DOMAIN, 'stg.example.com');
  assert.equal(frontendApp(env, 'platform')?.distributionId, 'EEXAMPLEPLATFORM');
  // platform-admin's HandoffStep reads VITE_BASE_DOMAIN → must be baked for staging
  // (else it falls back to the prod domain unitsync.one).
  assert.equal(frontendApp(env, 'platform')?.viteEnv.VITE_BASE_DOMAIN, 'stg.example.com');
});

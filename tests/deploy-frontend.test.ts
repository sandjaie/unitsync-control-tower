import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deployFrontends } from '../src/commands/deploy-frontend.js';
import { resolveEnv } from '../src/config/environments.js';

const sourceRef = { kind: 'local', path: '/tmp/does-not-matter' } as const;

test('gate off → every app reported blocked, nothing built', async () => {
  const env = { ...resolveEnv('staging'), frontends: { deployEnabled: false, apps: {} } };
  const res = await deployFrontends({} as never, env, { apps: ['cac'], sourceRef });
  const r = res[0]!;
  assert.equal(r.ok, false);
  assert.equal(r.failedStage, 'gate');
});

test('unconfigured app (docs) → not-provisioned refusal', async () => {
  const env = resolveEnv('staging');
  const res = await deployFrontends({} as never, env, { apps: ['docs'], sourceRef });
  const r = res[0]!;
  assert.equal(r.ok, false);
  assert.equal(r.failedStage, 'gate');
  assert.match(r.reason ?? '', /not provisioned/i);
});

test('preflight failure means sync is never attempted', async () => {
  const env = resolveEnv('staging');
  // Count every s3.send. HeadBucket (preflight) is the FIRST; syncDir's
  // PutObject/ListObjectsV2/DeleteObjects would be the 2nd+. If preflight's
  // throw correctly breaks the loop before build/sync, s3.send fires EXACTLY
  // once — proving no upload happened after a failed preflight.
  let s3Sends = 0;
  const clients = {
    sts: { send: () => Promise.resolve({ Account: '928747699841' }) },
    s3: {
      send: () => {
        s3Sends += 1;
        return Promise.reject(new Error('AccessDenied HeadBucket'));
      },
    },
    cloudfront: { send: () => Promise.resolve({}) },
  } as never;
  const res = await deployFrontends(clients, env, { apps: ['cac'], sourceRef });
  assert.equal(res[0]!.failedStage, 'preflight');
  assert.equal(s3Sends, 1); // only HeadBucket — syncDir never ran
});

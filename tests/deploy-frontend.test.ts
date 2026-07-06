import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { deployFrontends } from '../src/commands/deploy-frontend.js';
import { resolveEnv } from '../src/config/environments.js';
import { captureReporter } from '../src/ui/deploy-view/reporter.js';
import { sourceRefToBuildEnv } from '../src/build/deployment-env.js';
import { frontendStampBody } from '../src/build/frontend-identity.js';

const sourceRef = { kind: 'local', path: '/tmp/does-not-matter' } as const;

const IDENTITY_FIXTURE = fileURLToPath(new URL('./fixtures/deployment-identity.mjs', import.meta.url));

test('deploy wiring: env → stamp produces the #963-identical index metadata', async () => {
  // The build stage shells out to npm, so the existing tests short-circuit at
  // gate/preflight and never exercise it. Verify instead that the two pure
  // helpers the wiring composes produce exactly the index metadata deployFrontends
  // will pass to syncDir — using the real #963 format functions.
  const root = mkdtempSync(join(tmpdir(), 'uct-wire-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(IDENTITY_FIXTURE, join(root, 'scripts', 'deployment-identity.mjs'));

  const env = sourceRefToBuildEnv({ kind: 'release', tag: 'v1.4.0', sha: 'abc1234def5678', label: 'v1.4.0' }, root);
  const stamp = await frontendStampBody(env, root);
  const indexMetadata = stamp ? { 'uct-version': stamp } : undefined;
  // versionFrom('v1.4.0')='1.4.0', slugify('v1.4.0')='v1-4-0' (verified vs the fixture).
  assert.deepEqual(indexMetadata, { 'uct-version': '1.4.0+v1-4-0.abc1234' });
});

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

test('preflight reports per-check progress under one spinner (no static freeze)', async () => {
  const env = resolveEnv('staging');
  // Fail at the LAST preflight check (assertDistribution) so all three
  // progress messages fire first. sts + s3 resolve; cloudfront rejects.
  const clients = {
    sts: { send: () => Promise.resolve({ Account: '928747699841' }) },
    s3: { send: () => Promise.resolve({}) },
    cloudfront: { send: () => Promise.reject(new Error('AccessDenied GetDistribution')) },
  } as never;
  const { reporter, events } = captureReporter();
  await deployFrontends(clients, env, { apps: ['cac'], sourceRef }, { reporter });

  // One spinner opens (stageStart 'build'), then a progress line per preflight
  // check — this is what stops the "Preflight cac…" line from freezing.
  const progress = events.filter((e) => e.t === 'progress' && e.stage === 'build');
  assert.equal(progress.length, 3);
  assert.match((progress[0] as { detail: string }).detail, /verifying AWS account/i);
  assert.match((progress[1] as { detail: string }).detail, /checking bucket/i);
  assert.match((progress[2] as { detail: string }).detail, /checking CloudFront/i);
});

test('preflight closes its spinner before build reuses the build stage', async () => {
  const env = resolveEnv('staging');
  // All three preflight checks pass; the run then fails at build
  // (materializeSourceRef can't check out the fake /tmp ref). We only care
  // that preflight emitted a 'done' on the 'build' stage BEFORE build's own
  // 'start' — proving the preflight spinner is stopped, not orphaned to keep
  // ticking under the build output.
  const clients = {
    sts: { send: () => Promise.resolve({ Account: '928747699841' }) },
    s3: { send: () => Promise.resolve({}) },
    cloudfront: { send: () => Promise.resolve({}) },
  } as never;
  const { reporter, events } = captureReporter();
  await deployFrontends(clients, env, { apps: ['cac'], sourceRef }, { reporter });

  const preflightStartIdx = events.findIndex(
    (e) => e.t === 'start' && e.stage === 'build' && /Preflight/i.test(e.label),
  );
  const preflightDoneIdx = events.findIndex(
    (e) => e.t === 'done' && e.stage === 'build' && /Preflight/i.test(e.summary),
  );
  const buildStartIdx = events.findIndex(
    (e) => e.t === 'start' && e.stage === 'build' && /Building/i.test(e.label),
  );
  // Pin the full open→close→reopen pairing: preflight opens a spinner, closes
  // it, and only then does build reuse the stage. Asserting the start too
  // means dropping preflight's own stageStart can't slip through as "ordered".
  assert.ok(preflightStartIdx >= 0, 'preflight must open a spinner');
  assert.ok(preflightDoneIdx > preflightStartIdx, 'preflight must close the spinner it opened');
  assert.ok(
    buildStartIdx > preflightDoneIdx,
    'build stage must start only after preflight closed its spinner',
  );
});

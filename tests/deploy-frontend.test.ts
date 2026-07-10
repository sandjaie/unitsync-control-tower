import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { deployFrontends, deployFrontendFromArtifact } from '../backend/src/commands/deploy-frontend.js';
import { resolveEnv } from '../backend/src/config/environments.js';
import { captureReporter } from '../cli/src/ui/deploy-view/reporter.js';
import { sourceRefToBuildEnv } from '../backend/src/build/deployment-env.js';
import { frontendStampBody } from '../backend/src/build/frontend-identity.js';
import { packArtifact } from '../backend/src/build/frontend-artifact.js';
import { auditLogPath, configureAudit, type AuditRecord } from '../backend/src/audit.js';

const sourceRef = { kind: 'local', path: '/tmp/does-not-matter' } as const;
const suiteAuditDir = mkdtempSync(join(tmpdir(), 'uct-deploy-frontend-audit-'));
process.env.UCT_AUDIT_DIR = suiteAuditDir;
configureAudit({ echo: false });

after(() => {
  delete process.env.UCT_AUDIT_DIR;
  rmSync(suiteAuditDir, { recursive: true, force: true });
});

const IDENTITY_FIXTURE = fileURLToPath(new URL('./fixtures/deployment-identity.mjs', import.meta.url));

test('deploy wiring: env → stamp produces the #963-identical index metadata', async () => {
  // The build stage shells out to npm, so the existing tests short-circuit at
  // gate/preflight and never exercise it. Verify instead that the two pure
  // helpers the wiring composes produce exactly the index metadata deployFrontends
  // will pass to syncDir — using the real #963 format functions.
  const root = mkdtempSync(join(tmpdir(), 'uct-wire-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(IDENTITY_FIXTURE, join(root, 'scripts', 'deployment-identity.mjs'));
  execFileSync('git', ['init', '-q', '-b', 'master'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'identity'], { cwd: root });
  execFileSync('git', ['tag', 'v1.4.0'], { cwd: root });

  const env = await sourceRefToBuildEnv({ kind: 'release', tag: 'v1.4.0', sha: 'abc1234def5678', label: 'v1.4.0' }, root);
  const stamp = frontendStampBody(env, root);
  const indexMetadata = stamp ? { 'uct-version': stamp } : undefined;
  assert.deepEqual(indexMetadata, { 'uct-version': '1.4.0' });
});

test('gate off → every app reported blocked, nothing built', async () => {
  const env = { ...resolveEnv('staging'), frontends: { deployEnabled: false, apps: {} } };
  const res = await deployFrontends({} as never, env, { apps: ['cac'], sourceRef });
  const r = res[0]!;
  assert.equal(r.ok, false);
  assert.equal(r.failedStage, 'gate');
});

test('unconfigured app (platform absent from env config) → not-provisioned refusal', async () => {
  const env = resolveEnv('staging');
  const envNoPlatform = { ...env, frontends: { ...env.frontends, apps: { cac: env.frontends.apps.cac! } } };
  const res = await deployFrontends({} as never, envNoPlatform, { apps: ['platform'], sourceRef });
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
  // All three preflight checks pass; use a minimal clean UnitSync worktree so
  // identity resolution succeeds and the run reaches the build-stage start.
  // The missing frontend project then fails the actual build. We only care
  // that preflight emitted a 'done' on the 'build' stage BEFORE build's own
  // 'start' — proving the preflight spinner is stopped, not orphaned to keep
  // ticking under the build output.
  const clients = {
    sts: { send: () => Promise.resolve({ Account: '928747699841' }) },
    s3: { send: () => Promise.resolve({}) },
    cloudfront: { send: () => Promise.resolve({}) },
  } as never;
  const { reporter, events } = captureReporter();
  const root = mkdtempSync(join(tmpdir(), 'uct-preflight-build-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(IDENTITY_FIXTURE, join(root, 'scripts', 'deployment-identity.mjs'));
  execFileSync('git', ['init', '-q', '-b', 'develop'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'identity'], { cwd: root });
  execFileSync('git', ['tag', 'v1.0.0'], { cwd: root });
  await deployFrontends(clients, env, { apps: ['cac'], sourceRef: { kind: 'local', path: root } }, { reporter });
  rmSync(root, { recursive: true, force: true });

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

test('deployFrontendFromArtifact: downloads+syncs the artifact, no build, stamps uct-version from artifact metadata', async () => {
  const env = resolveEnv('staging');
  const src = mkdtempSync(join(tmpdir(), 'uct-artifact-src-'));
  writeFileSync(join(src, 'index.html'), '<html>from-artifact</html>');
  mkdirSync(join(src, 'assets'));
  writeFileSync(join(src, 'assets', 'app.4f2a.js'), 'console.log(1)');
  const artifactBuf = await packArtifact(src);

  let putIndexMetadata: Record<string, string> | undefined;
  let rejectInvalidation = false;
  const sends: string[] = [];
  const clients = {
    sts: { send: () => Promise.resolve({ Account: env.accountId }) },
    s3: {
      send: (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
        sends.push(cmd.constructor.name);
        if (cmd.constructor.name === 'HeadBucketCommand') return Promise.resolve({});
        if (cmd.constructor.name === 'HeadObjectCommand') {
          // The artifact's own S3 metadata (as headed pre-download), distinct
          // from the index.html metadata written during sync.
          return Promise.resolve({ Metadata: { 'uct-version': '1.9.0+artifact.abc1234' } });
        }
        if (cmd.constructor.name === 'GetObjectCommand') {
          return Promise.resolve({
            Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(artifactBuf)) },
          });
        }
        if (cmd.constructor.name === 'PutObjectCommand') {
          if (cmd.input.Key === 'index.html') {
            putIndexMetadata = cmd.input.Metadata as Record<string, string> | undefined;
          }
          return Promise.resolve({});
        }
        if (cmd.constructor.name === 'ListObjectsV2Command') {
          return Promise.resolve({ Contents: [], IsTruncated: false });
        }
        if (cmd.constructor.name === 'DeleteObjectsCommand') return Promise.resolve({});
        return Promise.resolve({});
      },
    },
    cloudfront: {
      send: (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === 'GetDistributionCommand') return Promise.resolve({ Distribution: {} });
        if (cmd.constructor.name === 'CreateInvalidationCommand') {
          if (rejectInvalidation) return Promise.reject(new Error('AccessDenied invalidation'));
          return Promise.resolve({ Invalidation: { Id: 'INV123' } });
        }
        return Promise.resolve({});
      },
    },
  } as never;

  // buildFrontendApp would shell to npm — proving it never runs is the point
  // of this test, so there's nothing to stub; if the implementation called it
  // against this fake `clients`, the run would throw well before returning ok.

  const result = await deployFrontendFromArtifact(clients, env, {
    app: 'cac',
    artifactKey: 'frontend/cac/develop-abc1234-staging.tar.gz',
  });

  assert.equal(result.ok, true);
  // index.html + assets/app.4f2a.js — the artifact tree syncDir's floor requires.
  assert.equal(result.uploaded, 2);
  assert.equal(result.invalidationId, 'INV123');
  assert.deepEqual(putIndexMetadata, { 'uct-version': '1.9.0+artifact.abc1234' });

  rejectInvalidation = true;
  const failed = await deployFrontendFromArtifact(clients, env, {
    app: 'cac',
    artifactKey: 'frontend/cac/develop-abc1234-staging.tar.gz',
  });
  const records = readFileSync(auditLogPath(), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AuditRecord);
  const failedAudit = records.at(-1)!;

  assert.equal(failed.ok, false);
  assert.equal(failed.failedStage, 'invalidate');
  assert.equal(failed.distributionId, env.frontends.apps.cac!.distributionId);
  assert.ok(failedAudit.detail?.includes(`bucket=${env.frontends.apps.cac!.bucket}`));
  assert.ok(failedAudit.detail?.includes(`dist=${env.frontends.apps.cac!.distributionId}`));
});

test('deployFrontendFromArtifact: a HeadObject throw right after a successful download does not leak the unpacked temp dir', async () => {
  const env = resolveEnv('staging');
  const src = mkdtempSync(join(tmpdir(), 'uct-artifact-src-'));
  writeFileSync(join(src, 'index.html'), '<html>from-artifact</html>');
  mkdirSync(join(src, 'assets'));
  writeFileSync(join(src, 'assets', 'app.4f2a.js'), 'console.log(1)');
  const artifactBuf = await packArtifact(src);

  const before = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('uct-artifact-')));

  const clients = {
    sts: { send: () => Promise.resolve({ Account: env.accountId }) },
    s3: {
      send: (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === 'HeadBucketCommand') return Promise.resolve({});
        if (cmd.constructor.name === 'GetObjectCommand') {
          return Promise.resolve({
            Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(artifactBuf)) },
          });
        }
        // downloadAndUnpack succeeds, then this HeadObject (reading the
        // artifact's own uct-version) throws — the temp dir it just unpacked
        // into must still get cleaned up (no orphaned mkdtemp).
        if (cmd.constructor.name === 'HeadObjectCommand') {
          return Promise.reject(new Error('ThrottlingException'));
        }
        return Promise.resolve({});
      },
    },
    cloudfront: {
      send: (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === 'GetDistributionCommand') return Promise.resolve({ Distribution: {} });
        return Promise.resolve({});
      },
    },
  } as never;

  const result = await deployFrontendFromArtifact(clients, env, {
    app: 'cac',
    artifactKey: 'frontend/cac/develop-abc1234-staging.tar.gz',
  });

  assert.equal(result.ok, false);
  assert.equal(result.failedStage, 'build');

  const after = readdirSync(tmpdir()).filter((n) => n.startsWith('uct-artifact-') && !before.has(n));
  assert.deepEqual(after, [], 'no new uct-artifact- temp dir should survive the call');
});

test('deployFrontendFromArtifact: records ONE audit entry with the artifact key (UCT-5 regression guard)', async () => {
  const auditDir = mkdtempSync(join(tmpdir(), 'uct-audit-'));
  process.env.UCT_AUDIT_DIR = auditDir;
  configureAudit({ echo: false });
  try {
    const env = resolveEnv('staging');
    const src = mkdtempSync(join(tmpdir(), 'uct-artifact-src-'));
    writeFileSync(join(src, 'index.html'), '<html>from-artifact</html>');
    mkdirSync(join(src, 'assets'));
    writeFileSync(join(src, 'assets', 'app.4f2a.js'), 'console.log(1)');
    const artifactBuf = await packArtifact(src);

    const clients = {
      sts: { send: () => Promise.resolve({ Account: env.accountId }) },
      s3: {
        send: (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
          if (cmd.constructor.name === 'HeadBucketCommand') return Promise.resolve({});
          if (cmd.constructor.name === 'HeadObjectCommand') {
            return Promise.resolve({ Metadata: { 'uct-version': '1.9.0+artifact.abc1234' } });
          }
          if (cmd.constructor.name === 'GetObjectCommand') {
            return Promise.resolve({
              Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(artifactBuf)) },
            });
          }
          if (cmd.constructor.name === 'PutObjectCommand') return Promise.resolve({});
          if (cmd.constructor.name === 'ListObjectsV2Command') {
            return Promise.resolve({ Contents: [], IsTruncated: false });
          }
          if (cmd.constructor.name === 'DeleteObjectsCommand') return Promise.resolve({});
          return Promise.resolve({});
        },
      },
      cloudfront: {
        send: (cmd: { constructor: { name: string } }) => {
          if (cmd.constructor.name === 'GetDistributionCommand') return Promise.resolve({ Distribution: {} });
          if (cmd.constructor.name === 'CreateInvalidationCommand') {
            return Promise.resolve({ Invalidation: { Id: 'INV123' } });
          }
          return Promise.resolve({});
        },
      },
    } as never;

    await deployFrontendFromArtifact(clients, env, {
      app: 'cac',
      artifactKey: 'frontend/cac/develop-abc1234-staging.tar.gz',
    });

    const lines = readFileSync(auditLogPath(), 'utf8').trim().split('\n');
    assert.equal(lines.length, 1, 'exactly one audit record per from-artifact deploy');
    const record = JSON.parse(lines[0]!) as AuditRecord;
    assert.equal(record.action, 'deploy');
    assert.equal(record.ok, true);
    assert.equal(record.artifact, 'frontend/cac/develop-abc1234-staging.tar.gz');
  } finally {
    delete process.env.UCT_AUDIT_DIR;
    rmSync(auditDir, { recursive: true, force: true });
  }
});

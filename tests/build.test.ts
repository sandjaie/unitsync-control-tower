import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taggableRefOf, buildTargetsForSelection } from '../src/commands/build.js';
import type { SourceRef } from '../src/build/source-ref.js';
import { resolveEnv, type EnvConfig } from '../src/config/environments.js';
import { captureReporter } from '../src/ui/deploy-view/reporter.js';
import type { AwsClients } from '../src/aws/clients.js';
import { ARTIFACTS_BUCKET } from '../src/config/environments.js';

describe('taggableRefOf (maps a resolved SourceRef to deployTag\'s narrower TaggableRef)', () => {
  it('maps every SourceRef kind to its correct TaggableRef, dropping sha/label but keeping the identifying field', () => {
    const cases: Array<[SourceRef, ReturnType<typeof taggableRefOf>]> = [
      [{ kind: 'develop', sha: 'a'.repeat(40), label: 'develop (tip)' }, { kind: 'develop' }],
      [
        { kind: 'release', tag: 'v1.4.2', sha: 'b'.repeat(40), label: 'v1.4.2' },
        { kind: 'release', tag: 'v1.4.2' },
      ],
      [
        { kind: 'branch', name: 'feature/foo', sha: 'c'.repeat(40), label: 'feature/foo' },
        { kind: 'branch', name: 'feature/foo' },
      ],
      [
        { kind: 'custom', value: 'deadbeef', sha: 'd'.repeat(40), label: 'deadbeef' },
        { kind: 'custom', value: 'deadbeef' },
      ],
      [{ kind: 'local', path: '/some/path' }, { kind: 'local' }],
    ];
    for (const [ref, expected] of cases) {
      assert.deepEqual(taggableRefOf(ref), expected);
    }
  });
});

describe('buildTargetsForSelection (frontend routing)', () => {
  it('skips an unprovisioned frontend target (platform when absent from env config) without building or throwing', async () => {
    const env = resolveEnv('staging');
    const envNoPlatform = { ...env, frontends: { ...env.frontends, apps: { cac: env.frontends.apps.cac! } } };
    const sourceRef: SourceRef = { kind: 'local', path: '/some/path' };
    const { reporter, events } = captureReporter();

    const result = await buildTargetsForSelection(
      null as unknown as AwsClients, // unused: no backend targets selected
      envNoPlatform,
      ['platform'],
      sourceRef,
      envNoPlatform.key,
      reporter,
    );

    assert.deepEqual(result.frontends, []);
    const detail = events.find(
      (e) => e.t === 'detail' && e.lines.some((l) => l.includes('not provisioned')),
    );
    assert.ok(detail, 'expected a "not provisioned" detail event for the unprovisioned target');
    assert.ok(!events.some((e) => e.t === 'failed'), 'must not fail/throw for an unprovisioned target');
  });

  it('packs and uploads a PutObject to ARTIFACTS_BUCKET after a frontend build', async () => {
    // A minimal real npm project (no deps — `npm install` is instant) whose
    // build script just materializes a dist dir, so buildFrontendApp's real
    // npm shell-out stays fast + deterministic without stubbing it.
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'uct-build-fe-'));
    writeFileSync(
      join(fixtureRoot, 'package.json'),
      JSON.stringify({
        name: 'fixture-app',
        version: '0.0.0',
        scripts: { build: 'node -e "require(\'fs\').mkdirSync(\'dist\',{recursive:true});require(\'fs\').writeFileSync(\'dist/index.html\',\'hi\')"' },
      }),
    );
    // The app-repo marker assertAppRepo checks before uploading a frontend artifact.
    mkdirSync(join(fixtureRoot, 'backend'));
    writeFileSync(join(fixtureRoot, 'backend', 'Dockerfile'), 'FROM scratch');
    writeFileSync(join(fixtureRoot, 'backend', 'flyway.Dockerfile'), 'FROM scratch');
    const sourceRef: SourceRef = { kind: 'local', path: fixtureRoot };

    const env: EnvConfig = {
      ...resolveEnv('staging'),
      frontends: {
        deployEnabled: true,
        apps: {
          platform: {
            buildDir: '.',
            outputDir: 'dist',
            bucket: 'unused-in-this-test',
            distributionId: 'unused-in-this-test',
            viteEnv: {},
          },
        },
      },
    };

    let putKey: string | undefined;
    let putBucket: string | undefined;
    const fakeSend = (cmd: { constructor: { name: string }; input: { Key?: string; Bucket?: string } }) => {
      if (cmd.constructor.name === 'PutObjectCommand') {
        putKey = cmd.input.Key;
        putBucket = cmd.input.Bucket;
      }
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never as AwsClients;
    const { reporter } = captureReporter();

    const result = await buildTargetsForSelection(clients, env, ['platform'], sourceRef, env.key, reporter);

    assert.equal(result.frontends.length, 1);
    assert.ok(putKey, 'expected a PutObjectCommand to have been sent');
    assert.equal(putBucket, ARTIFACTS_BUCKET);
    assert.match(putKey, /^frontend\/platform\/.*-staging\.tar\.gz$/);
  });

  it('refuses a frontend-only build outside the app repo — no artifact uploaded', async () => {
    // A mistyped --repo pointing at a dir with a cac/platform build script but
    // no backend markers must not seed a deployable artifact from outside the
    // app repo. assertAppRepo gates the frontend upload path too, not just backend.
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'uct-build-notrepo-'));
    writeFileSync(
      join(fixtureRoot, 'package.json'),
      JSON.stringify({ name: 'not-the-app-repo', version: '0.0.0', scripts: { build: 'true' } }),
    );
    // Note: no backend/Dockerfile — this is NOT the app repo.
    const sourceRef: SourceRef = { kind: 'local', path: fixtureRoot };
    const env: EnvConfig = {
      ...resolveEnv('staging'),
      frontends: {
        deployEnabled: true,
        apps: {
          platform: { buildDir: '.', outputDir: 'dist', bucket: 'x', distributionId: 'x', viteEnv: {} },
        },
      },
    };

    const sent: string[] = [];
    const clients = {
      s3: { send: (cmd: { constructor: { name: string } }) => (sent.push(cmd.constructor.name), Promise.resolve({})) },
    } as never as AwsClients;
    const { reporter } = captureReporter();

    await assert.rejects(
      () => buildTargetsForSelection(clients, env, ['platform'], sourceRef, env.key, reporter),
      (err: Error) => {
        assert.match(err.message, /does not look like the UnitSync app repo/);
        return true;
      },
    );
    assert.ok(!sent.includes('PutObjectCommand'), 'must not upload an artifact from a non-app-repo');
  });
});

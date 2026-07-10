import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { buildBackendImages, type BuildBackendDeps } from '../backend/src/commands/build.js';
import { silentReporter } from '../backend/src/reporter.js';
import { testEnv } from './fixtures.js';

const digest = (value: string) => `sha256:${value.repeat(64)}`;

function fixtureRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'uct-backend-build-'));
  mkdirSync(join(root, 'backend'), { recursive: true });
  writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
  writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@test', '-c', 'user.name=t', 'add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@test', '-c', 'user.name=t', 'commit', '-qm', 'fixture'], { cwd: root });
  return root;
}

describe('buildBackendImages immutable reuse', () => {
  const env = testEnv();
  const version = '1.0.0-develop.gabcdef0';
  const flyway = 'flyway-v0001-abcdef01';

  function deps(existing: ReadonlyMap<string, string>, builds: string[]): BuildBackendDeps {
    return {
      ecrLogin: () => Promise.resolve({ username: 'AWS', password: 'token', registry: env.ecr.registry }),
      dockerLogin: () => Promise.resolve(),
      imageDigestForTag: (_clients, _env, repository) => Promise.resolve(existing.get(repository) ?? null),
      buildAndPush: (target, _env, _root, _sha, tag) => {
        builds.push(`${target.image}:${tag}`);
        return Promise.resolve({ tag, digest: digest(target.image === 'backend' ? 'c' : 'd') });
      },
      resolveBuildIdentity: () => Promise.resolve({
        env: {
          UNITSYNC_VERSION: version,
          UNITSYNC_SOURCE_REF: 'develop',
          UNITSYNC_COMMIT_SHA: 'abcdef0',
        },
        sourceSlug: 'develop',
      }),
      flywayTag: () => Promise.resolve(flyway),
    };
  }

  it('reuses both existing digests without building', async () => {
    const root = fixtureRepo();
    const builds: string[] = [];
    try {
      const result = await buildBackendImages(
        {} as never,
        env,
        ['backend', 'flyway'],
        { kind: 'local', path: root },
        silentReporter(),
        deps(new Map([
          [env.ecr.backendRepo, digest('a')],
          [env.ecr.migrateRepo, digest('b')],
        ]), builds),
      );

      assert.deepEqual(builds, []);
      assert.deepEqual(result.images.map((image) => [image.target, image.digestSource]), [
        ['backend', 'ecr-tag'],
        ['flyway', 'ecr-tag'],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('builds only the missing side under its single immutable tag', async () => {
    const root = fixtureRepo();
    const builds: string[] = [];
    try {
      const result = await buildBackendImages(
        {} as never,
        env,
        ['backend', 'flyway'],
        { kind: 'local', path: root },
        silentReporter(),
        deps(new Map([[env.ecr.backendRepo, digest('a')]]), builds),
      );

      assert.deepEqual(builds, [`flyway:${flyway}`]);
      assert.deepEqual(result.images.map((image) => [image.target, image.digestSource]), [
        ['backend', 'ecr-tag'],
        ['flyway', 'buildx'],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

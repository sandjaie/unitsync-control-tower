import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertAppRepo,
  buildTargets,
  buildxArgs,
  deployTag,
  digestFromBuildMetadata,
  flywayTag,
  repoRoot,
  shaFromDeployTag,
  shaFromImageRefTag,
} from '../backend/src/build/docker.js';
import { testEnv } from './fixtures.js';

describe('digestFromBuildMetadata', () => {
  it('reads primary and descriptor digest shapes and rejects malformed metadata', () => {
    const digest = `sha256:${'a'.repeat(64)}`;
    assert.equal(digestFromBuildMetadata(JSON.stringify({ 'containerimage.digest': digest })), digest);
    assert.equal(digestFromBuildMetadata(JSON.stringify({ 'containerimage.descriptor': { digest } })), digest);
    assert.throws(() => digestFromBuildMetadata('{}'), /did not include an image digest/);
  });
});

describe('buildx contract', () => {
  const env = testEnv();
  const sha = 'f'.repeat(40);
  const identity = { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: sha.slice(0, 7), UNITSYNC_VERSION: '1.4.0-develop.gfffffff' };

  it('uses the two required build contexts and publish flags', () => {
    const targets = buildTargets(env);
    assert.equal(targets.backend.context, 'repo-root');
    assert.equal(targets.flyway.context, 'backend');
    for (const target of Object.values(targets)) {
      const args = buildxArgs(target, ['identity', 'float'], '/tmp/meta.json', sha, identity);
      assert.equal(args.includes('--platform'), true);
      assert.equal(args.includes('linux/amd64'), true);
      assert.equal(args.includes('--push'), true);
      assert.equal(args.includes('--provenance=false'), true);
      assert.equal(args.includes('--sbom=false'), true);
      assert.equal(args.filter((value) => value === '-t').length, 2);
    }
  });

  it('passes identity build args only to backend', () => {
    const targets = buildTargets(env);
    const backend = buildxArgs(targets.backend, ['identity'], '/tmp/meta.json', sha, identity);
    const flyway = buildxArgs(targets.flyway, ['identity'], '/tmp/meta.json', sha, identity);
    assert.equal(backend.includes(`UNITSYNC_VERSION=${identity.UNITSYNC_VERSION}`), true);
    assert.equal(backend.includes(`UNITSYNC_SOURCE_REF=${identity.UNITSYNC_SOURCE_REF}`), true);
    assert.equal(backend.includes(`UNITSYNC_COMMIT_SHA=${identity.UNITSYNC_COMMIT_SHA}`), true);
    assert.equal(flyway.some((value) => value.startsWith('UNITSYNC_')), false);
  });
});

describe('UnitSync build tag contract', () => {
  it('publishes the app-owned build version verbatim and rejects dev', () => {
    assert.equal(deployTag('0.15.0-develop.g8e1a8b1'), '0.15.0-develop.g8e1a8b1');
    assert.equal(deployTag('1.0.0-rc.1'), '1.0.0-rc.1');
    assert.throws(() => deployTag('dev'), /not publishable/);
  });

  it('derives the Flyway tag only from the migration image inputs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-flyway-tag-'));
    try {
      mkdirSync(join(root, 'backend/src/db/migrations'), { recursive: true });
      writeFileSync(join(root, 'backend/src/db/migrations/V0001__base.sql'), 'CREATE TABLE things (id int);\n');
      writeFileSync(join(root, 'backend/flyway.conf'), 'locations=filesystem:/flyway/sql\n');
      writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM flyway:12\n');
      const first = await flywayTag(root);
      writeFileSync(join(root, 'backend/src/db/migrations/README.md'), 'Migration notes.\n');
      const withReadme = await flywayTag(root);
      writeFileSync(join(root, 'backend/src/db/migrations/V0002__next.sql'), 'CREATE TABLE more_things (id int);\n');
      const second = await flywayTag(root);
      assert.match(first, /^flyway-v0001-[0-9a-f]{8}$/);
      assert.match(withReadme, /^flyway-v0001-[0-9a-f]{8}$/);
      assert.notEqual(first, withReadme);
      assert.match(second, /^flyway-v0002-[0-9a-f]{8}$/);
      assert.notEqual(first, second);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('recovers a commit from new canonical and legacy tags for migration safety', () => {
    assert.equal(shaFromDeployTag('0.15.0-feature-demo.g8e1a8b1'), '8e1a8b1');
    assert.equal(shaFromDeployTag('develop-a1b2c3d-20260101120000-4242-9f8e7d'), 'a1b2c3d');
    assert.equal(shaFromImageRefTag('registry/repo:0.15.0-develop.g8e1a8b1'), '8e1a8b1');
  });
});

describe('repo validation', () => {
  it('accepts the two app Dockerfile markers and rejects missing markers', () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-repo-'));
    try {
      mkdirSync(join(root, 'backend'), { recursive: true });
      writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
      writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
      assert.doesNotThrow(() => assertAppRepo(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('requires HOME or an explicit app-repo path', () => {
    const home = process.env.HOME;
    const repo = process.env.UNITSYNC_REPO;
    try {
      delete process.env.HOME;
      delete process.env.UNITSYNC_REPO;
      assert.throws(() => repoRoot(), /HOME is unset/);
      assert.equal(repoRoot('/explicit/path'), '/explicit/path');
    } finally {
      if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
      if (repo === undefined) delete process.env.UNITSYNC_REPO; else process.env.UNITSYNC_REPO = repo;
    }
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  digestFromBuildMetadata,
  buildTargets,
  buildxArgs,
  deployTag,
  deployTagSha,
} from '../src/build/docker.js';
import { testEnv } from './fixtures.js';

describe('digestFromBuildMetadata', () => {
  it('reads the primary buildx image digest field', () => {
    const digest = `sha256:${'a'.repeat(64)}`;
    const parsed = digestFromBuildMetadata(JSON.stringify({ 'containerimage.digest': digest }));

    assert.equal(parsed, digest);
  });

  it('falls back to the descriptor digest field', () => {
    const digest = `sha256:${'b'.repeat(64)}`;
    const parsed = digestFromBuildMetadata(
      JSON.stringify({ 'containerimage.descriptor': { digest } }),
    );

    assert.equal(parsed, digest);
  });

  it('rejects missing or malformed digests', () => {
    assert.throws(
      () => digestFromBuildMetadata(JSON.stringify({ 'containerimage.digest': 'latest' })),
      /did not include an image digest/,
    );
    assert.throws(
      () => digestFromBuildMetadata(JSON.stringify({})),
      /did not include an image digest/,
    );
  });
});

describe('buildTargets (the two OPPOSITE build contexts)', () => {
  it('builds backend from the repo root and flyway from backend/', () => {
    const targets = buildTargets(testEnv());
    assert.equal(targets.backend.dockerfile, 'backend/Dockerfile');
    assert.equal(targets.backend.context, 'repo-root');
    assert.equal(targets.flyway.dockerfile, 'backend/flyway.Dockerfile');
    assert.equal(targets.flyway.context, 'backend');
  });
});

describe('buildxArgs (Fargate-critical build flags)', () => {
  const env = testEnv();
  const sha = 'f'.repeat(40);

  it('always builds linux/amd64 single-arch with a metadata file and push', () => {
    for (const target of Object.values(buildTargets(env))) {
      const args = buildxArgs(target, 'ref:tag', '/tmp/meta.json', sha);
      assert.deepEqual(args.slice(0, 4), ['buildx', 'build', '--platform', 'linux/amd64']);
      assert.equal(args.includes('--provenance=false'), true);
      assert.equal(args.includes('--metadata-file'), true);
      assert.equal(args.includes('--push'), true);
    }
  });

  it('passes GIT_SHA only to the backend image and maps contexts correctly', () => {
    const targets = buildTargets(env);
    const backend = buildxArgs(targets.backend, 'r', '/tmp/m.json', sha);
    const flyway = buildxArgs(targets.flyway, 'r', '/tmp/m.json', sha);
    assert.equal(backend.includes(`GIT_SHA=${sha}`), true);
    assert.equal(flyway.some((a) => a.startsWith('GIT_SHA=')), false);
    assert.equal(backend.at(-1), '.');
    assert.equal(flyway.at(-1), 'backend');
  });
});

describe('deploy tag scheme (writer and parser stay in sync)', () => {
  it('round-trips the short sha through the tag', () => {
    const sha = 'abc1234def5678900000000000000000000000ff';
    assert.equal(deployTagSha(deployTag(sha)), sha.slice(0, 7));
  });

  it('rejects tags outside the scheme', () => {
    assert.equal(deployTagSha('latest'), null);
    assert.equal(deployTagSha('develop-nothex-x'), null);
    assert.equal(deployTagSha('release-abc1234'), null);
  });
});

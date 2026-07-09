import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  digestFromBuildMetadata,
  buildTargets,
  buildxArgs,
  deployTag,
  deployTagSha,
  shaFromDeployTag,
  shaFromImageRefTag,
  assertAppRepo,
  repoRoot,
  tagPrefix,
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
  const identity = {
    UNITSYNC_SOURCE_REF: 'develop',
    UNITSYNC_COMMIT_SHA: sha,
    UNITSYNC_VERSION: 'v1.4.0',
  };

  it('always builds linux/amd64 single-arch with a metadata file and push', () => {
    for (const target of Object.values(buildTargets(env))) {
      const args = buildxArgs(target, 'ref:tag', '/tmp/meta.json', sha, identity);
      assert.deepEqual(args.slice(0, 4), ['buildx', 'build', '--platform', 'linux/amd64']);
      assert.equal(args.includes('--provenance=false'), true);
      assert.equal(args.includes('--metadata-file'), true);
      assert.equal(args.includes('--push'), true);
    }
  });

  it('passes GIT_SHA + UNITSYNC_* identity args only to the backend image, maps contexts correctly', () => {
    const targets = buildTargets(env);
    const backend = buildxArgs(targets.backend, 'r', '/tmp/m.json', sha, identity);
    const flyway = buildxArgs(targets.flyway, 'r', '/tmp/m.json', sha, identity);

    // Backend carries the full deployment identity (GIT_SHA legacy + the three
    // UNITSYNC_* the app's version.ts reads, env-first). Assert each value is
    // immediately preceded by its `--build-arg` flag — a bare `KEY=value` with
    // no flag would pass a plain `includes` but `docker buildx` would reject it.
    const precededByBuildArg = (args: string[], value: string) => {
      const i = args.indexOf(value);
      return i > 0 && args[i - 1] === '--build-arg';
    };
    assert.equal(precededByBuildArg(backend, `GIT_SHA=${sha}`), true);
    assert.equal(precededByBuildArg(backend, `UNITSYNC_VERSION=${identity.UNITSYNC_VERSION}`), true);
    assert.equal(precededByBuildArg(backend, `UNITSYNC_SOURCE_REF=${identity.UNITSYNC_SOURCE_REF}`), true);
    assert.equal(precededByBuildArg(backend, `UNITSYNC_COMMIT_SHA=${identity.UNITSYNC_COMMIT_SHA}`), true);

    // Flyway declares no identity ARGs — it must get none of them.
    assert.equal(flyway.some((a) => a.startsWith('GIT_SHA=')), false);
    assert.equal(flyway.some((a) => a.startsWith('UNITSYNC_')), false);

    assert.equal(backend.at(-1), '.');
    assert.equal(flyway.at(-1), 'backend');
  });
});

describe('assertAppRepo (build the right codebase or not at all)', () => {
  it('accepts a directory carrying both app-repo Dockerfile markers', () => {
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

  it('refuses a directory missing the markers, naming them', () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-notrepo-'));
    try {
      assert.throws(
        () => assertAppRepo(root),
        (e: Error) =>
          e.message.includes('backend/Dockerfile') &&
          e.message.includes('backend/flyway.Dockerfile') &&
          e.message.includes('UNITSYNC_REPO'),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('repoRoot', () => {
  it('fails loudly when HOME is unset and no override was given', () => {
    const savedHome = process.env.HOME;
    const savedRepo = process.env.UNITSYNC_REPO;
    try {
      delete process.env.HOME;
      delete process.env.UNITSYNC_REPO;
      assert.throws(() => repoRoot(), /HOME is unset/);
      assert.equal(repoRoot('/explicit/path'), '/explicit/path');
    } finally {
      if (savedHome !== undefined) process.env.HOME = savedHome;
      if (savedRepo !== undefined) process.env.UNITSYNC_REPO = savedRepo;
    }
  });
});

describe('deploy tag scheme (writer and parser stay in sync across ref kinds)', () => {
  const sha = 'abc1234def5678900000000000000000000000ff';

  it('tags a develop build as develop-<sha>-<unique>', () => {
    const tag = deployTag({ kind: 'develop' }, sha);
    assert.match(tag, /^develop-abc1234-/);
    assert.equal(deployTagSha(tag), sha.slice(0, 7));
  });

  it('tags a release build as release-<slug>-<sha>-<unique>', () => {
    const tag = deployTag({ kind: 'release', tag: 'v1.4.2' }, sha);
    assert.match(tag, /^release-v1-4-2-abc1234-/);
    assert.equal(deployTagSha(tag), sha.slice(0, 7));
  });

  it('tags a branch/custom build as ref-<slug>-<sha>-<unique>', () => {
    const branchTag = deployTag({ kind: 'branch', name: 'feature/foo' }, sha);
    assert.match(branchTag, /^ref-feature-foo-abc1234-/);
    assert.equal(deployTagSha(branchTag), sha.slice(0, 7));

    const customTag = deployTag({ kind: 'custom', value: 'abc1234def' }, sha);
    assert.match(customTag, /^ref-/);
    assert.equal(deployTagSha(customTag), sha.slice(0, 7));
  });

  it('tags a local build as local-<sha>-<unique>', () => {
    const tag = deployTag({ kind: 'local' }, sha);
    assert.match(tag, /^local-abc1234-/);
    assert.equal(deployTagSha(tag), sha.slice(0, 7));
  });

  it('rejects tags outside the scheme', () => {
    assert.equal(deployTagSha('latest'), null);
    assert.equal(deployTagSha('develop-nothex-x'), null);
    assert.equal(deployTagSha('release-abc1234'), null);
  });

  it('extracts the REAL trailing sha, not a hex+digit run embedded earlier in a branch/custom slug', () => {
    // Adversarial case caught in review: a hotfix-style branch named after a
    // PRIOR commit + a date/ticket suffix (a realistic naming convention) can
    // itself contain "<hex>-<8+ digits>" before the actual build sha. A
    // leftmost/unanchored match would extract the slug's embedded value
    // instead of the real sha migration-safety needs to recover the live
    // commit — the parser must be anchored on the full trailing unique-suffix
    // shape, not just "sha followed by digits", to disambiguate.
    const realSha = 'deadbeef1234567890abcdef1234567890abcdef';
    const tag = deployTag({ kind: 'branch', name: 'hotfix/abc1234-20260101-regression' }, realSha);
    assert.equal(deployTagSha(tag), realSha.slice(0, 7));
  });

  it('keeps parsing a tag pushed under the OLD develop-<sha>-<unique> scheme (backward compatibility)', () => {
    // A literal, independent of any writer function — this is the actual
    // shape uniqueTagSuffix() has always produced (unchanged by this PR):
    // <17-digit timestamp>-<pid digits>-<hex nonce>. Real tags already
    // pushed to ECR before this generalization must keep parsing correctly.
    const oldSchemeTag = 'develop-a1b2c3d-20260101120000-4242-9f8e7d';
    assert.equal(deployTagSha(oldSchemeTag), 'a1b2c3d');
  });
});

describe('shaFromDeployTag (recover the live commit sha, incl. bare legacy tags)', () => {
  const sha = 'abc1234def5678900000000000000000000000ff';

  it('recovers the sha from the current full-suffix scheme (delegates to deployTagSha)', () => {
    const tag = deployTag({ kind: 'develop' }, sha);
    assert.equal(shaFromDeployTag(tag), sha.slice(0, 7));
  });

  it('recovers the sha from a bare develop-<sha> tag (older scheme, no unique suffix)', () => {
    assert.equal(shaFromDeployTag('develop-45d504b'), '45d504b');
    assert.equal(shaFromDeployTag('develop-a1b2c3d4e5'), 'a1b2c3d4e5');
  });

  it('recovers the sha from a bare local-<sha> tag', () => {
    assert.equal(shaFromDeployTag('local-45d504b'), '45d504b');
  });

  it('returns null for ambiguous slugged bare forms (release-/ref-)', () => {
    // The slug/sha boundary is undecidable without guessing; a wrong guess is
    // worse than scan-all, so these deliberately do NOT recover.
    assert.equal(shaFromDeployTag('release-v1-4-2-45d504b'), null);
    assert.equal(shaFromDeployTag('ref-feature-foo-45d504b'), null);
  });

  it('returns null for non-hex, too-short, and non-deploy tags', () => {
    assert.equal(shaFromDeployTag('develop-nothex'), null);
    assert.equal(shaFromDeployTag('develop-abc12'), null); // < 7 hex chars
    assert.equal(shaFromDeployTag('latest'), null);
    assert.equal(shaFromDeployTag(`sha256:${'a'.repeat(64)}`), null);
  });
});

describe('tagPrefix (artifact key stem)', () => {
  it('produces a greppable slug per ref kind', () => {
    assert.equal(tagPrefix({ kind: 'develop' }), 'develop');
    assert.equal(tagPrefix({ kind: 'release', tag: 'v1.4.0' }), 'release-v1-4-0');
    assert.equal(tagPrefix({ kind: 'branch', name: 'feature/x' }), 'ref-feature-x');
    assert.equal(tagPrefix({ kind: 'custom', value: 'abc123' }), 'ref-abc123');
    assert.equal(tagPrefix({ kind: 'local' }), 'local');
  });
});

describe('shaFromImageRefTag (pull the sha out of a full image ref)', () => {
  const REG = '494506752611.dkr.ecr.ap-south-1.amazonaws.com';
  const REPO = 'us-shared-ap-south-1-ecr-repository-backend-api-reg-01';

  it('recovers the sha from a tag-referenced image (registry has no port)', () => {
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}:develop-45d504b`), '45d504b');
  });

  it('recovers the sha from a full-suffix tag on an image ref', () => {
    const tag = 'develop-a1b2c3d-20260101120000-4242-9f8e7d';
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}:${tag}`), 'a1b2c3d');
  });

  it('ignores a registry :port colon and reads the real trailing tag', () => {
    assert.equal(shaFromImageRefTag(`localhost:5000/${REPO}:develop-45d504b`), '45d504b');
  });

  it('returns null for a digest-only ref (no tag to parse)', () => {
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}@sha256:${'d'.repeat(64)}`), null);
  });

  it('returns null for an untagged ref and for an unrecoverable tag', () => {
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}`), null);
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}:latest`), null);
  });

  it('returns null for a PORTED untagged ref (the registry:port colon is not a tag)', () => {
    // Pins the `lastColon <= lastSlash` guard specifically: a `<` here would
    // slice `5000/repo` as the tag. The portless untagged case above would
    // still pass with `<`, so this is the assertion that catches that edit.
    assert.equal(shaFromImageRefTag('localhost:5000/repo'), null);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { artifactKey, artifactMetadata, packArtifact, uploadArtifact } from '../src/build/frontend-artifact.js';
import { ARTIFACTS_BUCKET } from '../src/config/environments.js';

describe('artifactKey', () => {
  it('builds the per-env key with the tagPrefix + sha7 stem', () => {
    assert.equal(
      artifactKey('platform', { kind: 'develop', sha: 'abc123f0000', label: 'develop (tip)' }, 'abc123f0000', 'staging'),
      'frontend/platform/develop-abc123f-staging.tar.gz',
    );
    assert.equal(
      artifactKey('cac', { kind: 'release', tag: 'v1.4.0', sha: '9f2b1c0000', label: 'v1.4.0' }, '9f2b1c0000', 'staging'),
      'frontend/cac/release-v1-4-0-9f2b1c0-staging.tar.gz',
    );
  });

  it('local ref without a contentHash stays backward-compatible', () => {
    assert.equal(
      artifactKey('platform', { kind: 'local', path: '/repo' }, 'abc123f0000', 'staging'),
      'frontend/platform/local-abc123f-staging.tar.gz',
    );
  });

  it('local ref with a contentHash inserts it before the env segment', () => {
    assert.equal(
      artifactKey('platform', { kind: 'local', path: '/repo' }, 'abc123f0000', 'staging', 'deadbeef'),
      'frontend/platform/local-abc123f-deadbeef-staging.tar.gz',
    );
  });

  it('different contentHashes on the same local ref/sha yield different keys', () => {
    const a = artifactKey('platform', { kind: 'local', path: '/repo' }, 'abc123f0000', 'staging', 'deadbeef');
    const b = artifactKey('platform', { kind: 'local', path: '/repo' }, 'abc123f0000', 'staging', 'cafef00d');
    assert.notEqual(a, b);
  });

  it('non-local refs ignore contentHash entirely', () => {
    const ref = { kind: 'develop' as const, sha: 'abc123f0000', label: 'develop (tip)' };
    const withoutHash = artifactKey('platform', ref, 'abc123f0000', 'staging');
    const withHash = artifactKey('platform', ref, 'abc123f0000', 'staging', 'deadbeef');
    assert.equal(withoutHash, withHash);
    assert.equal(withoutHash, 'frontend/platform/develop-abc123f-staging.tar.gz');
  });
});

describe('artifactMetadata', () => {
  it('stamps uct-version with the full stamp when one is given', () => {
    const md = artifactMetadata(
      { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc123f0000', UNITSYNC_VERSION: '1.4.0' },
      '2026-07-09T00:00:00.000Z',
      'sandjaie',
      '1.4.0+develop.abc123f',
    );
    assert.equal(md['uct-source-ref'], 'develop');
    assert.equal(md['uct-commit-sha'], 'abc123f0000');
    // full stamp, not the bare idEnv.UNITSYNC_VERSION — this must match what the
    // rebuild deploy path writes to live index.html (frontendStampBody's format)
    // or liveArtifactKey's version match never fires.
    assert.equal(md['uct-version'], '1.4.0+develop.abc123f');
    assert.equal(md['uct-built-at'], '2026-07-09T00:00:00.000Z');
    assert.equal(md['uct-built-by'], 'sandjaie');
  });

  it('falls back to the bare version when stamp is null (pre-#963 worktree)', () => {
    const md = artifactMetadata(
      { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc123f0000', UNITSYNC_VERSION: '1.4.0' },
      '2026-07-09T00:00:00.000Z',
      'sandjaie',
      null,
    );
    assert.equal(md['uct-version'], '1.4.0');
  });
});

describe('packArtifact', () => {
  it('produces a gzipped tar of the output dir contents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-pack-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html>hi</html>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');

    const buf = await packArtifact(dir);
    assert.ok(buf.length > 0, 'tar buffer must be non-empty');
    // gzip magic bytes 0x1f 0x8b
    assert.equal(buf[0], 0x1f);
    assert.equal(buf[1], 0x8b);
    // untar the buffer and confirm the entries are present + flat (paths relative to dir)
    const listed = spawnSync('tar', ['-tzf', '-'], { input: buf, encoding: 'utf8' }).stdout;
    assert.match(listed, /(^|\n)\.?\/?index\.html(\n|$)/);
    assert.match(listed, /assets\/app\.js/);
  });
});

describe('uploadArtifact', () => {
  it('PutObjects the tar to the shared artifacts bucket with metadata', async () => {
    let captured: Record<string, unknown> | null = null;
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'PutObjectCommand') captured = cmd.input;
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    const md = {
      'uct-source-ref': 'develop',
      'uct-commit-sha': 'abc123f',
      'uct-version': '1.4.0',
      'uct-built-at': '2026-07-09T00:00:00.000Z',
      'uct-built-by': 'sandjaie',
    };
    await uploadArtifact(clients, 'frontend/platform/develop-abc123f-staging.tar.gz', Buffer.from('x'), md);
    assert.ok(captured);
    assert.equal((captured as Record<string, unknown>).Bucket, ARTIFACTS_BUCKET);
    assert.equal((captured as Record<string, unknown>).Key, 'frontend/platform/develop-abc123f-staging.tar.gz');
    assert.deepEqual((captured as Record<string, unknown>).Metadata, md);
  });
});

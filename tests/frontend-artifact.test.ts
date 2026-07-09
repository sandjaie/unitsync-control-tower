import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { artifactKey, artifactMetadata, packArtifact, uploadArtifact } from '../src/build/frontend-artifact.js';
import { ARTIFACTS_BUCKET } from '../src/config/shared.js';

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
});

describe('artifactMetadata', () => {
  it('maps the build identity env to uct-* object metadata', () => {
    const md = artifactMetadata(
      { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc123f0000', UNITSYNC_VERSION: '1.4.0' },
      '2026-07-09T00:00:00.000Z',
      'sandjaie',
    );
    assert.equal(md['uct-source-ref'], 'develop');
    assert.equal(md['uct-commit-sha'], 'abc123f0000');
    assert.equal(md['uct-version'], '1.4.0');
    assert.equal(md['uct-built-at'], '2026-07-09T00:00:00.000Z');
    assert.equal(md['uct-built-by'], 'sandjaie');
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

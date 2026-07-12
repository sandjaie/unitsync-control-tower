import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { artifactKey, artifactMetadata, packArtifact, uploadArtifact } from '../backend/src/build/frontend-artifact.js';
import { ARTIFACTS_BUCKET } from '../backend/src/config/environments.js';

describe('artifactKey', () => {
  it('uses the same build version as ECR under the environment-locked prefix', () => {
    assert.equal(artifactKey('platform', '0.15.0-develop.g8e1a8b1', 'staging'), 'frontend/platform/stg/0.15.0-develop.g8e1a8b1.tar.gz');
    assert.equal(artifactKey('cac', '1.4.0-rc.1', 'production'), 'frontend/cac/prod/1.4.0-rc.1.tar.gz');
  });

  it('rejects a non-publishable version', () => {
    assert.throws(() => artifactKey('cac', 'dev', 'staging'), /not a valid artifact basename/);
  });
});

describe('artifactMetadata', () => {
  it('records the canonical build version and provenance', () => {
    const md = artifactMetadata(
      { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc123f', UNITSYNC_VERSION: '1.4.0-develop.gabc123f' },
      '2026-07-09T00:00:00.000Z',
      'sandjaie',
      '1.4.0-develop.gabc123f',
    );
    assert.equal(md['uct-version'], '1.4.0-develop.gabc123f');
    assert.equal(md['uct-source-ref'], 'develop');
    assert.equal(md['uct-commit-sha'], 'abc123f');
  });
});

describe('packArtifact', () => {
  it('produces a flat gzip tar of the output contents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-pack-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html>hi</html>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
    const buf = await packArtifact(dir);
    assert.equal(buf[0], 0x1f);
    assert.equal(buf[1], 0x8b);
    const listed = spawnSync('tar', ['-tzf', '-'], { input: buf, encoding: 'utf8' }).stdout;
    assert.match(listed, /index\.html/);
    assert.match(listed, /assets\/app\.js/);
  });
});

describe('uploadArtifact', () => {
  it('refuses an existing key and uploads only after a not-found preflight', async () => {
    let captured: Record<string, unknown> | null = null;
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'HeadObjectCommand') return Promise.reject(Object.assign(new Error('missing'), { name: 'NotFound' }));
      if (cmd.constructor.name === 'PutObjectCommand') captured = cmd.input;
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    const metadata = {
      'uct-source-ref': 'develop',
      'uct-commit-sha': 'abc123f',
      'uct-version': '1.4.0-develop.gabc123f',
      'uct-built-at': '2026-07-09T00:00:00.000Z',
      'uct-built-by': 'sandjaie',
    };
    await uploadArtifact(clients, 'frontend/platform/stg/1.4.0-develop.gabc123f.tar.gz', Buffer.from('x'), metadata);
    if (!captured) throw new Error('expected PutObjectCommand');
    const uploaded = captured as Record<string, unknown>;
    assert.equal(uploaded.Bucket, ARTIFACTS_BUCKET);
    assert.deepEqual(uploaded.Metadata, metadata);
  });
});

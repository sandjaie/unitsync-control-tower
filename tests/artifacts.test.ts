import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listArtifacts,
  downloadAndUnpack,
  artifactPickerRows,
  liveArtifactKey,
  rollbackArtifactRows,
  type ArtifactRow,
} from '../src/aws/artifacts.js';
import { packArtifact } from '../src/build/frontend-artifact.js';

describe('listArtifacts', () => {
  it('lists env-filtered artifacts newest-first with metadata', async () => {
    const older = new Date('2026-07-01T00:00:00Z');
    const newer = new Date('2026-07-08T00:00:00Z');
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'ListObjectsV2Command') {
        return Promise.resolve({
          Contents: [
            { Key: 'frontend/platform/develop-aaa1111-staging.tar.gz', LastModified: older },
            { Key: 'frontend/platform/develop-bbb2222-staging.tar.gz', LastModified: newer },
            { Key: 'frontend/platform/develop-ccc3333-production.tar.gz', LastModified: newer }, // wrong env → filtered
          ],
          IsTruncated: false,
        });
      }
      if (cmd.constructor.name === 'HeadObjectCommand') {
        const key = cmd.input.Key as string;
        return Promise.resolve({ Metadata: { 'uct-version': key.includes('bbb') ? '1.4.0' : '1.3.0' }, LastModified: key.includes('bbb') ? newer : older });
      }
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    const rows = await listArtifacts(clients, 'platform', 'staging');
    assert.equal(rows.length, 2); // production one filtered out
    assert.equal(rows[0]!.key, 'frontend/platform/develop-bbb2222-staging.tar.gz'); // newest first
    assert.equal(rows[0]!.version, '1.4.0');
  });
});

describe('downloadAndUnpack', () => {
  it('GetObjects and untars a real tar buffer back to files', async () => {
    const src = mkdtempSync(join(tmpdir(), 'uct-art-src-'));
    writeFileSync(join(src, 'index.html'), '<html>art</html>');
    mkdirSync(join(src, 'assets'));
    writeFileSync(join(src, 'assets', 'a.js'), 'X');
    const buf = await packArtifact(src);

    const fakeSend = (cmd: { constructor: { name: string } }) => {
      if (cmd.constructor.name === 'GetObjectCommand') {
        return Promise.resolve({ Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(buf)) } });
      }
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    const outDir = await downloadAndUnpack(clients, 'frontend/platform/develop-abc123f-staging.tar.gz');
    assert.ok(existsSync(join(outDir, 'index.html')));
    assert.equal(readFileSync(join(outDir, 'index.html'), 'utf8'), '<html>art</html>');
    assert.ok(existsSync(join(outDir, 'assets', 'a.js')));
    // the downloaded tarball must be cleaned up, not left leaking in outDir
    assert.ok(!existsSync(join(outDir, 'artifact.tar.gz')));
  });
});

describe('artifactPickerRows', () => {
  const older = new Date('2026-07-01T00:00:00Z').toISOString();
  const newer = new Date('2026-07-08T00:00:00Z').toISOString();
  const now = new Date('2026-07-08T01:00:00Z').getTime();

  it('newest-first, legible label with version, no bare hash, all selectable, first selected', () => {
    const rows: ArtifactRow[] = [
      { key: 'frontend/platform/develop-aaa1111-staging.tar.gz', app: 'platform', version: '1.3.0', builtAt: new Date(older), env: 'staging' },
      { key: 'frontend/platform/develop-bbb2222-staging.tar.gz', app: 'platform', version: '1.4.0', builtAt: new Date(newer), env: 'staging' },
    ];
    const picked = artifactPickerRows(rows, now);
    assert.equal(picked.length, 2);
    assert.equal(picked[0]!.id, 'frontend/platform/develop-bbb2222-staging.tar.gz'); // newest first
    assert.equal(picked[0]!.label, 'platform · 1.4.0 (bbb2222)');
    assert.match(picked[0]!.badges[0]!, /^built /);
    assert.equal(picked[0]!.badges[1], 'staging');
    assert.equal(picked[0]!.selectable, true);
    assert.equal(picked[0]!.selected, true);
    assert.equal(picked[1]!.selected, false);
    assert.equal(picked[1]!.selectable, true);
    // no bare hash: label always carries the app/version context around the sha
    for (const row of picked) assert.doesNotMatch(row.label, /^[0-9a-f]{7}$/);
  });

  it('falls back to the key stem when version is null (still no bare hash)', () => {
    const rows: ArtifactRow[] = [
      { key: 'frontend/cac/develop-ccc3333-staging.tar.gz', app: 'cac', version: null, builtAt: new Date(older), env: 'staging' },
    ];
    const picked = artifactPickerRows(rows, now);
    assert.equal(picked[0]!.label, 'cac · develop-ccc3333-staging (ccc3333)');
  });
});

describe('rollback artifact rows', () => {
  const rows: ArtifactRow[] = [
    { key: 'k-new', app: 'platform' as const, version: '1.4.0', builtAt: new Date('2026-07-08'), env: 'staging' },
    { key: 'k-old', app: 'platform' as const, version: '1.3.0', builtAt: new Date('2026-07-01'), env: 'staging' },
  ];
  it('locks the LIVE row and preselects the newest non-live', () => {
    assert.equal(liveArtifactKey(rows, '1.4.0'), 'k-new');
    const picker = rollbackArtifactRows(rows, 'k-new', Date.parse('2026-07-09'));
    const live = picker.find((r) => r.id === 'k-new')!;
    const other = picker.find((r) => r.id === 'k-old')!;
    assert.equal(live.selectable, false);
    assert.ok(live.badges.includes('LIVE'));
    assert.equal(other.selectable, true);
    assert.equal(other.selected, true); // newest non-live preselected
  });

  // Both deploy paths (rebuild + from-artifact) now stamp uct-version with the
  // SAME full `<version>+<slug>.<sha7>` format (see frontend-artifact.ts's
  // artifactMetadata) — this proves liveArtifactKey's exact match works
  // regardless of which path put the current index.html live.
  it('matches a full-stamp liveVersion against an artifact stamped the same way', () => {
    const stampedRows: ArtifactRow[] = [
      { key: 'k-a', app: 'platform' as const, version: '1.4.0+develop.abc123f', builtAt: new Date('2026-07-08'), env: 'staging' },
      { key: 'k-b', app: 'platform' as const, version: '1.4.0+develop.def456a', builtAt: new Date('2026-07-01'), env: 'staging' },
    ];
    // A rebuild deploy wrote this exact full stamp to live index.html.
    assert.equal(liveArtifactKey(stampedRows, '1.4.0+develop.abc123f'), 'k-a');
    // A different commit's stamp must not match.
    assert.equal(liveArtifactKey(stampedRows, '1.4.0+develop.zzzzzzz'), null);
  });
});

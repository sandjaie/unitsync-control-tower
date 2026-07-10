import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listArtifacts,
  downloadAndUnpack,
  liveArtifactKey,
  type ArtifactRow,
} from '../backend/src/aws/artifacts.js';
import { artifactPickerRows, rollbackArtifactRows } from '../cli/src/commands/artifact-rows.js';
import { packArtifact } from '../backend/src/build/frontend-artifact.js';

describe('listArtifacts', () => {
  it('lists env-filtered artifacts newest-first with metadata', async () => {
    const older = new Date('2026-07-01T00:00:00Z');
    const newer = new Date('2026-07-08T00:00:00Z');
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'ListObjectsV2Command') {
        return Promise.resolve({
          Contents: [
            { Key: 'frontend/platform/stg/1.3.0-develop.gaaa1111.tar.gz', LastModified: older },
            { Key: 'frontend/platform/stg/1.4.0-develop.gbbb2222.tar.gz', LastModified: newer },
            { Key: 'frontend/platform/prod/1.4.0-develop.gccc3333.tar.gz', LastModified: newer }, // wrong env → filtered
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
    assert.equal(rows[0]!.key, 'frontend/platform/stg/1.4.0-develop.gbbb2222.tar.gz'); // newest first
    assert.equal(rows[0]!.version, '1.4.0');
  });

  it('returns only the ten most recent artifacts by default', async () => {
    const contents = Array.from({ length: 12 }, (_, index) => ({
      Key: `frontend/cac/stg/1.4.${index}-develop.gabc1234.tar.gz`,
      LastModified: new Date(Date.UTC(2026, 6, index + 1)),
    }));
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'ListObjectsV2Command') {
        return Promise.resolve({ Contents: contents, IsTruncated: false });
      }
      if (cmd.constructor.name === 'HeadObjectCommand') {
        return Promise.resolve({ Metadata: { 'uct-version': cmd.input.Key }, LastModified: new Date() });
      }
      return Promise.resolve({});
    };

    const rows = await listArtifacts({ s3: { send: fakeSend } } as never, 'cac', 'staging');

    assert.equal(rows.length, 10);
    assert.match(rows[0]!.key, /1\.4\.11-/);
    assert.match(rows[9]!.key, /1\.4\.2-/);

    const allRows = await listArtifacts({ s3: { send: fakeSend } } as never, 'cac', 'staging', null);
    assert.equal(allRows.length, 12);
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
    const outDir = await downloadAndUnpack(clients, 'frontend/platform/stg/1.4.0-develop.gabc123f.tar.gz');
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
      { key: 'frontend/platform/stg/1.3.0-develop.gaaa1111.tar.gz', app: 'platform', version: '1.3.0', builtAt: new Date(older), env: 'staging' },
      { key: 'frontend/platform/stg/1.4.0-develop.gbbb2222.tar.gz', app: 'platform', version: '1.4.0', builtAt: new Date(newer), env: 'staging' },
    ];
    const picked = artifactPickerRows(rows, now);
    assert.equal(picked.length, 2);
    assert.equal(picked[0]!.id, 'frontend/platform/stg/1.4.0-develop.gbbb2222.tar.gz'); // newest first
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
      { key: 'frontend/cac/stg/1.4.0-develop.gccc3333.tar.gz', app: 'cac', version: null, builtAt: new Date(older), env: 'staging' },
    ];
    const picked = artifactPickerRows(rows, now);
    assert.equal(picked[0]!.label, 'cac · 1.4.0-develop.gccc3333 (ccc3333)');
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

  it('matches the canonical build version against an artifact stamped the same way', () => {
    const stampedRows: ArtifactRow[] = [
      { key: 'k-a', app: 'platform' as const, version: '1.4.0-develop.gabc123f', builtAt: new Date('2026-07-08'), env: 'staging' },
      { key: 'k-b', app: 'platform' as const, version: '1.4.0-develop.gdef456a', builtAt: new Date('2026-07-01'), env: 'staging' },
    ];
    assert.equal(liveArtifactKey(stampedRows, '1.4.0-develop.gabc123f'), 'k-a');
    // A different commit's stamp must not match.
    assert.equal(liveArtifactKey(stampedRows, '1.4.0-develop.gzzzzzzz'), null);
  });
});

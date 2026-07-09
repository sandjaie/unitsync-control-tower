import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listArtifacts } from '../src/aws/artifacts.js';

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

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { cacheControlFor, contentTypeFor, staleKeys, syncDir, headBucket, headObject } from '../backend/src/aws/s3.js';

describe('cacheControlFor', () => {
  it('is no-cache for index.html, immutable for a fingerprinted asset', () => {
    assert.equal(cacheControlFor('index.html'), 'public, max-age=0, must-revalidate');
    assert.equal(cacheControlFor('assets/app.4f2a.js'), 'public, max-age=31536000, immutable');
  });

  it('is no-cache for stable (unfingerprinted) root public files', () => {
    assert.equal(cacheControlFor('favicon.ico'), 'public, max-age=0, must-revalidate');
    assert.equal(cacheControlFor('manifest.json'), 'public, max-age=0, must-revalidate');
    assert.equal(cacheControlFor('robots.txt'), 'public, max-age=0, must-revalidate');
    assert.equal(cacheControlFor('sw.js'), 'public, max-age=0, must-revalidate');
  });
});

describe('contentTypeFor', () => {
  it('derives MIME from extension, defaults to octet-stream', () => {
    assert.equal(contentTypeFor('index.html'), 'text/html');
    assert.equal(contentTypeFor('assets/app.js'), 'text/javascript');
    assert.equal(contentTypeFor('assets/app.css'), 'text/css');
    assert.equal(contentTypeFor('assets/logo.svg'), 'image/svg+xml');
    assert.equal(contentTypeFor('assets/blob.bin'), 'application/octet-stream');
  });
});

describe('staleKeys', () => {
  it('returns existing keys absent from the new set', () => {
    assert.deepEqual(staleKeys(['a', 'old.js', 'b'], ['a', 'b']), ['old.js']);
    assert.deepEqual(staleKeys([], ['a']), []);
    assert.deepEqual(staleKeys(['a'], ['a']), []);
  });
});

describe('headBucket', () => {
  it('resolves without throwing when s3.send succeeds', async () => {
    const clients = { s3: { send: () => Promise.resolve({}) } } as never;
    await assert.doesNotReject(() => headBucket(clients, 'some-bucket'));
  });

  it('wraps a send failure with an enable_frontend_deploy hint', async () => {
    const clients = {
      s3: { send: () => Promise.reject(new Error('AccessDenied')) },
    } as never;
    await assert.rejects(
      () => headBucket(clients, 'some-bucket'),
      (err: Error) => {
        assert.match(err.message, /enable_frontend_deploy/);
        return true;
      },
    );
  });
});

describe('syncDir', () => {
  it('uploads every file under dir with the right key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-sync-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html>');
    writeFileSync(join(dir, 'assets', 'app.4f2a.js'), 'console.log(1)');

    const puts: string[] = [];
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const name = cmd.constructor.name;
      if (name === 'PutObjectCommand') puts.push(cmd.input.Key as string);
      // ListObjectsV2Command and DeleteObjectsCommand both resolve to {} here —
      // the stub has no existing bucket keys to return, so staleKeys always
      // computes an empty delete set. Stale-delete correctness is covered
      // separately by the pure staleKeys test above.
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;

    const res = await syncDir(clients, { dir, bucket: 'b' });
    assert.deepEqual(puts.sort(), ['assets/app.4f2a.js', 'index.html']);
    assert.equal(res.uploaded, 2);
    assert.equal(res.deleted, 0); // stub returns no existing keys — see comment above
  });

  // syncDir deletes every live key absent from dir, so an incomplete build wipes
  // the site. tar exits 0 on a contentless archive, so the artifact deploy path
  // can reach syncDir with one. Both halves of the floor are checked.
  for (const [name, seed] of [
    ['no index.html at all', (d: string) => writeFileSync(join(d, 'stray.js'), 'x')],
    ['index.html nested, not top-level', (d: string) => {
      mkdirSync(join(d, 'sub'));
      writeFileSync(join(d, 'sub', 'index.html'), '<html>');
    }],
    ['index.html but no assets/ (would delete every JS/CSS)', (d: string) =>
      writeFileSync(join(d, 'index.html'), '<html>')],
  ] as const) {
    it(`refuses to sync: ${name} — deleting nothing`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'uct-sync-'));
      seed(dir);

      const sent: string[] = [];
      const fakeSend = (cmd: { constructor: { name: string } }) => {
        sent.push(cmd.constructor.name);
        return Promise.resolve({});
      };
      const clients = { s3: { send: fakeSend } } as never;

      await assert.rejects(
        () => syncDir(clients, { dir, bucket: 'b' }),
        (err: Error) => {
          assert.match(err.message, /not a complete frontend build/);
          return true;
        },
      );
      // The guard must fire before any S3 call — nothing uploaded, nothing deleted.
      assert.deepEqual(sent, []);
    });
  }

  it('rejects a symlink in the dir, never reading its target, sending nothing', async () => {
    // A poisoned artifact could carry assets/app.js -> /etc/passwd. tar preserves
    // the link, and following it would upload a host file to a public bucket.
    // walkKeys must reject the symlink rather than resolve+read it.
    const secret = mkdtempSync(join(tmpdir(), 'uct-secret-'));
    const secretFile = join(secret, 'secret.txt');
    writeFileSync(secretFile, 'TOP-SECRET');
    const dir = mkdtempSync(join(tmpdir(), 'uct-sync-'));
    writeFileSync(join(dir, 'index.html'), '<html>');
    mkdirSync(join(dir, 'assets'));
    symlinkSync(secretFile, join(dir, 'assets', 'app.js'));

    let uploads = 0;
    const fakeSend = (cmd: { constructor: { name: string } }) => {
      if (cmd.constructor.name === 'PutObjectCommand') uploads += 1;
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;

    await assert.rejects(
      () => syncDir(clients, { dir, bucket: 'b' }),
      (err: Error) => {
        assert.match(err.message, /not a regular file|symlink/);
        return true;
      },
    );
    // walkKeys throws before the upload loop, so the secret is never read/uploaded.
    assert.equal(uploads, 0);
  });

  it('rejects a symlinked directory too (not just symlinked files)', async () => {
    // A symlink-to-dir reports isDirectory()=false under withFileTypes, so it
    // must hit the reject branch, not get recursed into (which would re-open the
    // traversal it closes for files).
    const outside = mkdtempSync(join(tmpdir(), 'uct-outside-'));
    writeFileSync(join(outside, 'file.txt'), 'x');
    const dir = mkdtempSync(join(tmpdir(), 'uct-sync-'));
    writeFileSync(join(dir, 'index.html'), '<html>');
    symlinkSync(outside, join(dir, 'assets')); // assets/ is a symlink to an outside dir

    const clients = { s3: { send: () => Promise.resolve({}) } } as never;
    await assert.rejects(
      () => syncDir(clients, { dir, bucket: 'b' }),
      (err: Error) => (assert.match(err.message, /not a regular file|symlink/), true),
    );
  });

  it('rejects when DeleteObjects reports a per-key error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-sync-'));
    writeFileSync(join(dir, 'index.html'), '<html>');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'app.4f2a.js'), 'x');

    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const name = cmd.constructor.name;
      if (name === 'PutObjectCommand') return Promise.resolve({});
      if (name === 'ListObjectsV2Command') {
        return Promise.resolve({ Contents: [{ Key: 'old.js' }], IsTruncated: false });
      }
      if (name === 'DeleteObjectsCommand') {
        return Promise.resolve({
          Errors: [{ Key: 'old.js', Code: 'AccessDenied', Message: 'no' }],
        });
      }
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;

    await assert.rejects(
      () => syncDir(clients, { dir, bucket: 'b' }),
      (err: Error) => {
        assert.match(err.message, /old\.js/);
        assert.match(err.message, /AccessDenied/);
        return true;
      },
    );
  });

  it('attaches indexMetadata to index.html only, not other keys', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-sync-meta-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html>');
    writeFileSync(join(dir, 'assets', 'app.4f2a.js'), 'x');

    const puts: Record<string, unknown>[] = [];
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'PutObjectCommand') puts.push(cmd.input);
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;

    await syncDir(clients, { dir, bucket: 'b' }, { indexMetadata: { 'uct-version': '1.4.0+develop.abc1234' } });

    const index = puts.find((p) => p.Key === 'index.html')!;
    const asset = puts.find((p) => p.Key === 'assets/app.4f2a.js')!;
    assert.deepEqual(index.Metadata, { 'uct-version': '1.4.0+develop.abc1234' });
    assert.equal(asset.Metadata, undefined);
  });

  it('omits Metadata when opts is absent (backward compatible)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-sync-nometa-'));
    writeFileSync(join(dir, 'index.html'), '<html>');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'app.4f2a.js'), 'x');
    const puts: Record<string, unknown>[] = [];
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'PutObjectCommand') puts.push(cmd.input);
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    await syncDir(clients, { dir, bucket: 'b' });
    const index = puts.find((p) => p.Key === 'index.html');
    assert.equal(index!.Metadata, undefined);
  });
});

describe('headObject', () => {
  it('parses Metadata and LastModified from the SDK response', async () => {
    const when = new Date('2026-07-06T09:00:00.000Z');
    const clients = {
      s3: {
        send: () => Promise.resolve({ Metadata: { 'uct-version': '0.15.0+develop.f28e0a7' }, LastModified: when }),
      },
    } as never;
    const out = await headObject(clients, 'some-bucket', 'index.html');
    assert.deepEqual(out.metadata, { 'uct-version': '0.15.0+develop.f28e0a7' });
    assert.equal(out.lastModified, when);
  });

  it('defaults metadata to {} when the object has none', async () => {
    const clients = { s3: { send: () => Promise.resolve({}) } } as never;
    const out = await headObject(clients, 'some-bucket', 'index.html');
    assert.deepEqual(out.metadata, {});
    assert.equal(out.lastModified, undefined);
  });
});

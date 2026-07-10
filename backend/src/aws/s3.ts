/**
 * File: backend/src/aws/s3.ts
 * Purpose: Typed S3 sync for the static frontends — walk a local dist dir and
 *   upload each file with the right Cache-Control (immutable fingerprinted
 *   assets; no-cache index.html) + Content-Type, then delete bucket keys no
 *   longer present (the `aws s3 sync --delete` equivalent). Pure helpers
 *   (cache/content-type/stale-set) are split out for unit tests; the SDK I/O
 *   is the thin shell.
 * Consumers: backend/src/aws/artifacts.ts, backend/src/commands/deploy-frontend.ts, backend/src/commands/status.ts, cli/src/commands/rollback.ts
 * Feature: UnitSync deploy control tower — frontend S3 deploy.
 */
import { readFile } from 'node:fs/promises';
import { relative, join, sep, posix, extname } from 'node:path';
import { readdirSync } from 'node:fs';
import {
  PutObjectCommand,
  DeleteObjectsCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import type { AwsClients } from './clients.js';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'public, max-age=0, must-revalidate';

/** Only Vite's fingerprinted build output (under assets/, content-hashed) is
 * safe to cache immutably. index.html and any top-level public file
 * (favicon.ico, manifest.json, robots.txt, sw.js, …) have STABLE names but
 * are only covered by the /index.html invalidation, so they must revalidate. */
export function cacheControlFor(key: string): string {
  const fingerprinted = key.startsWith('assets/');
  return fingerprinted ? IMMUTABLE : NO_CACHE;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.map': 'application/json',
};

/** MIME from extension; unknown → octet-stream (browsers won't guess-execute). */
export function contentTypeFor(key: string): string {
  return CONTENT_TYPES[extname(key).toLowerCase()] ?? 'application/octet-stream';
}

/** Keys present in the bucket but absent from the new dist → to delete. */
export function staleKeys(existing: readonly string[], next: readonly string[]): string[] {
  const keep = new Set(next);
  return existing.filter((k) => !keep.has(k));
}

/** Recursively list files under dir as POSIX-style S3 keys (relative to dir).
 *  Rejects symlinks (and other non-regular entries) rather than following them:
 *  a downloaded artifact is untrusted, and a symlink like
 *  `assets/app.js -> /etc/passwd` would otherwise be read via its target and
 *  its contents uploaded to a public bucket. Dirents report the link itself
 *  (like lstat), so this never resolves one. */
function walkKeys(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkKeys(full, base));
    else if (entry.isFile()) out.push(relative(base, full).split(sep).join(posix.sep));
    else
      throw new Error(
        `Refusing to sync ${base}: '${relative(base, full)}' is not a regular file ` +
          `(${entry.isSymbolicLink() ? 'symlink' : 'special file'}). Artifacts must contain only files and directories.`,
      );
  }
  return out;
}

/** Preflight: confirm the bucket is reachable AND writable-account before sync. */
export async function headBucket(clients: AwsClients, bucket: string): Promise<void> {
  try {
    await clients.s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (e) {
    throw new Error(
      `Cannot access S3 bucket '${bucket}': ${(e as Error).message}\n` +
        `If this is AccessDenied, the app-deploy role is missing s3 perms — apply ` +
        `enable_frontend_deploy in the infra repo.`,
      { cause: e },
    );
  }
}

/** Read an object's user metadata + last-modified without downloading its body.
 * Status uses this on `index.html` to read the deploy stamp (Metadata keys come
 * back lowercased and un-prefixed, e.g. 'uct-version') and its mtime. */
export async function headObject(
  clients: AwsClients,
  bucket: string,
  key: string,
): Promise<{ metadata: Record<string, string>; lastModified: Date | undefined }> {
  const out = await clients.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  return { metadata: out.Metadata ?? {}, lastModified: out.LastModified };
}

/** Upload every file in dir, then delete bucket keys no longer present. */
export async function syncDir(
  clients: AwsClients,
  args: { readonly dir: string; readonly bucket: string },
  opts: { readonly indexMetadata?: Record<string, string> } = {},
): Promise<{ uploaded: number; deleted: number }> {
  const keys = walkKeys(args.dir);
  // Non-empty floor: this function deletes every live key absent from `dir`, so
  // a partial `dir` wipes the site. Both callers feed it a built frontend — the
  // rebuild path from vite's dist/, the artifact path from an untarred artifact
  // of that same tree — and vite always emits a top-level index.html plus
  // fingerprinted assets/ (cacheControlFor relies on the same assumption).
  // `tar` exits 0 on a contentless archive, so refuse here rather than trust
  // the producer: an index-only tree wouldn't wipe the site to nothing, but it
  // would delete every JS/CSS asset the page needs.
  const hasAssets = keys.some((k) => k.startsWith('assets/'));
  if (!keys.includes('index.html') || !hasAssets) {
    throw new Error(
      `Refusing to sync ${args.bucket}: ${args.dir} is not a complete frontend build ` +
        `(${keys.length} file(s); index.html=${keys.includes('index.html')}, assets/=${hasAssets}). ` +
        `Syncing it would delete live keys.`,
    );
  }
  for (const key of keys) {
    const body = await readFile(join(args.dir, key));
    // Stamp deploy identity onto index.html ONLY (walkKeys yields the top-level
    // index as exactly 'index.html'). Metadata is per-object-version, so this
    // re-stamps on every deploy and self-refreshes.
    const metadata = key === 'index.html' ? opts.indexMetadata : undefined;
    await clients.s3.send(
      new PutObjectCommand({
        Bucket: args.bucket,
        Key: key,
        Body: body,
        CacheControl: cacheControlFor(key),
        ContentType: contentTypeFor(key),
        ...(metadata ? { Metadata: metadata } : {}),
      }),
    );
  }

  // ponytail: single ListObjectsV2 call, no pagination — static frontend
  // dists run to a few hundred files, well under the 1000-key page cap.
  // Upgrade to paginateListObjectsV2 if a dist ever exceeds that.
  const existing: string[] = [];
  let continuationToken: string | undefined;
  do {
    const input: { Bucket: string; ContinuationToken?: string } = { Bucket: args.bucket };
    if (continuationToken) input.ContinuationToken = continuationToken;
    const page = await clients.s3.send(new ListObjectsV2Command(input));
    for (const obj of page.Contents ?? []) if (obj.Key) existing.push(obj.Key);
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  const toDelete = staleKeys(existing, keys);
  // DeleteObjects caps at 1000 keys/request — chunk defensively.
  let deleted = 0;
  for (let i = 0; i < toDelete.length; i += 1000) {
    const chunk = toDelete.slice(i, i + 1000);
    const out = await clients.s3.send(
      new DeleteObjectsCommand({
        Bucket: args.bucket,
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }),
    );
    const first = out.Errors?.[0];
    if (first) {
      throw new Error(
        `S3 DeleteObjects failed for ${out.Errors?.length ?? 1} key(s) in ${args.bucket} ` +
          `(e.g. ${first.Key}: ${first.Code} ${first.Message}). Stale assets may remain.`,
      );
    }
    deleted += chunk.length;
  }
  return { uploaded: keys.length, deleted };
}

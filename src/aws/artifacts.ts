/**
 * File: src/aws/artifacts.ts
 * Purpose: The frontend artifact CONSUMER side — page through the shared
 *   artifacts bucket under frontend/<app>/, keep only the requested env's
 *   tars, sort newest-first, and head each surviving key for its provenance
 *   metadata (version, built-at); then GetObject + untar a chosen key to a
 *   fresh temp dir for the deploy step. Read-only counterpart to
 *   build/frontend-artifact.ts's uploadArtifact.
 * Consumers: tests (next task wires this into the deploy/rollback picker).
 * Feature: UnitSync deploy control tower — artifact split.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { AwsClients } from './clients.js';
import { headObject } from './s3.js';
import { ARTIFACTS_BUCKET } from '../config/shared.js';
import type { FrontendAppKey, EnvKey } from '../config/environments.js';

export interface ArtifactRow {
  readonly key: string;
  readonly app: FrontendAppKey;
  readonly version: string | null;
  readonly builtAt: Date | undefined;
  readonly env: string;
}

/** List the last `limit` artifacts for `app`/`env`, newest first, each with its
 *  stamped version read back via HeadObject. Mirrors the ListObjectsV2
 *  pagination loop in s3.ts's syncDir. */
export async function listArtifacts(
  clients: AwsClients,
  app: FrontendAppKey,
  env: EnvKey,
  limit = 10,
): Promise<ArtifactRow[]> {
  const prefix = `frontend/${app}/`;
  const suffix = `-${env}.tar.gz`;
  const found: { key: string; lastModified: Date | undefined }[] = [];
  let continuationToken: string | undefined;
  do {
    const input: { Bucket: string; Prefix: string; ContinuationToken?: string } = {
      Bucket: ARTIFACTS_BUCKET,
      Prefix: prefix,
      ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
    };
    const page = await clients.s3.send(new ListObjectsV2Command(input));
    for (const obj of page.Contents ?? []) {
      if (obj.Key?.endsWith(suffix)) found.push({ key: obj.Key, lastModified: obj.LastModified });
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);

  found.sort((a, b) => (b.lastModified?.getTime() ?? 0) - (a.lastModified?.getTime() ?? 0));
  const top = found.slice(0, limit);

  const rows: ArtifactRow[] = [];
  for (const { key } of top) {
    const { metadata, lastModified } = await headObject(clients, ARTIFACTS_BUCKET, key);
    rows.push({ key, app, version: metadata['uct-version'] ?? null, builtAt: lastModified, env });
  }
  return rows;
}

/** GetObject `key` from the shared artifacts bucket and untar it into a fresh
 *  `mkdtemp` dir, returning that dir. Mirrors docker.ts's mkdtemp+spawn shape.
 *  Caller owns cleanup (rm the returned dir once done with it). */
export async function downloadAndUnpack(clients: AwsClients, key: string): Promise<string> {
  const out = await clients.s3.send(new GetObjectCommand({ Bucket: ARTIFACTS_BUCKET, Key: key }));
  const bytes = await out.Body!.transformToByteArray();

  const workDir = await mkdtemp(join(tmpdir(), 'uct-artifact-'));
  const tarFile = join(workDir, 'artifact.tar.gz');
  await writeFile(tarFile, bytes);

  const outDir = await mkdtemp(join(tmpdir(), 'uct-artifact-'));
  await new Promise<void>((res, rej) => {
    const child = spawn('tar', ['-xzf', tarFile, '-C', outDir], { stdio: 'inherit' });
    child.on('error', rej);
    child.on('close', (code) => (code === 0 ? res() : rej(new Error(`tar exited ${code}`))));
  });
  return outDir;
}

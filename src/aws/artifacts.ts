/**
 * File: src/aws/artifacts.ts
 * Purpose: The frontend artifact CONSUMER-side listing — page through the
 *   shared artifacts bucket under frontend/<app>/, keep only the requested
 *   env's tars, sort newest-first, and head each surviving key for its
 *   provenance metadata (version, built-at). Read-only counterpart to
 *   build/frontend-artifact.ts's uploadArtifact.
 * Consumers: none yet (next task wires this into the deploy/rollback picker).
 * Feature: UnitSync deploy control tower — artifact split.
 */
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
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

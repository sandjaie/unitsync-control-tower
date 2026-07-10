/**
 * File: backend/src/build/frontend-artifact.ts
 * Purpose: The frontend artifact PRODUCER — build the per-env S3 key, the
 *   provenance metadata, tar the built output dir, and upload it to the shared
 *   artifacts bucket. The app-owned build version is the immutable basename.
 * Consumers: backend/src/commands/build.ts
 * Feature: UnitSync deploy control tower — artifact split.
 */
import { spawn } from 'node:child_process';
import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { ARTIFACTS_BUCKET, type FrontendAppKey, type EnvKey } from '../config/environments.js';
import type { BuildIdentityEnv } from './deployment-env.js';
import type { AwsClients } from '../aws/clients.js';

/** The S3 key is version-aligned with the backend and Flyway ECR tags. Frontend
 * bundles are environment-locked, so staging uses `stg` rather than promoting a
 * bundle across environments. */
export function artifactKey(
  app: FrontendAppKey,
  version: string,
  env: EnvKey,
): string {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`UnitSync build version '${version}' is not a valid artifact basename.`);
  }
  return `frontend/${app}/${artifactEnv(env)}/${version}.tar.gz`;
}

function artifactEnv(env: EnvKey): 'stg' | 'prod' {
  if (env === 'staging') return 'stg';
  if (env === 'production') return 'prod';
  throw new Error('Unsupported artifact environment.');
}

export interface ArtifactMetadata {
  readonly 'uct-source-ref': string;
  readonly 'uct-commit-sha': string;
  readonly 'uct-version': string;
  readonly 'uct-built-at': string;
  readonly 'uct-built-by': string;
}

/** Provenance stamped on the S3 object — read back by the deploy/rollback picker
 *  (so rows show version + built-at) and applied to index.html at deploy time.
 *  `stamp` is the canonical UnitSync build version, identical to the ECR tag
 *  and artifact basename. It is null only for an unpublished `dev` build. */
export function artifactMetadata(
  idEnv: BuildIdentityEnv,
  builtAtIso: string,
  builtBy: string,
  stamp: string | null,
): ArtifactMetadata {
  return {
    'uct-source-ref': idEnv.UNITSYNC_SOURCE_REF,
    'uct-commit-sha': idEnv.UNITSYNC_COMMIT_SHA,
    'uct-version': stamp ?? idEnv.UNITSYNC_VERSION,
    'uct-built-at': builtAtIso,
    'uct-built-by': builtBy,
  };
}

/** Tar+gzip the built output dir into a Buffer (streamed via `tar -czf -`, no
 *  temp file). `-C outDir .` yields a flat archive of the dir's contents (the
 *  same tree syncDir uploads), so the consumer's `tar -xzf` restores it 1:1. */
export function packArtifact(outDir: string): Promise<Buffer> {
  return new Promise((res, rej) => {
    const child = spawn('tar', ['-czf', '-', '-C', outDir, '.'], {
      stdio: ['inherit', 'pipe', 'inherit'],
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', rej);
    child.on('close', (code) =>
      code === 0 ? res(Buffer.concat(chunks)) : rej(new Error(`tar exited ${code}`)),
    );
  });
}

/** Upload the tar to the shared artifacts bucket. Reached by name via the env's
 *  own S3 client — cross-account access is gated by the bucket resource policy
 *  (the ECR-push analog), no AssumeRole. */
export async function uploadArtifact(
  clients: AwsClients,
  key: string,
  body: Buffer,
  metadata: ArtifactMetadata,
): Promise<void> {
  try {
    await clients.s3.send(new HeadObjectCommand({ Bucket: ARTIFACTS_BUCKET, Key: key }));
    throw new Error(`Refusing to overwrite existing frontend artifact ${key}.`);
  } catch (error) {
    const code = (error as { name?: string; $metadata?: { httpStatusCode?: number } }).name;
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (code !== 'NotFound' && code !== 'NoSuchKey' && status !== 404) throw error;
  }
  await clients.s3.send(
    new PutObjectCommand({
      Bucket: ARTIFACTS_BUCKET,
      Key: key,
      Body: body,
      ContentType: 'application/gzip',
      Metadata: { ...metadata },
    }),
  );
}

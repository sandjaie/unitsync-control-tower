/**
 * File: src/build/frontend-artifact.ts
 * Purpose: The frontend artifact PRODUCER — build the per-env S3 key, the
 *   provenance metadata, tar the built output dir, and upload it to the shared
 *   artifacts bucket. Immutable, per (app, ref, env); reuses docker.ts's
 *   tagPrefix for a legible, greppable key stem shared with the sibling image.
 * Consumers: none yet — wired into the build command's frontend loop next.
 * Feature: UnitSync deploy control tower — artifact split.
 */
import { spawn } from 'node:child_process';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { tagPrefix } from './docker.js';
import { taggableRefOf } from './source-ref.js'; // moved here in this task (see plan note)
import type { SourceRef } from './source-ref.js';
import type { FrontendAppKey, EnvKey } from '../config/environments.js';
import type { BuildIdentityEnv } from './deployment-env.js';
import type { AwsClients } from '../aws/clients.js';
import { ARTIFACTS_BUCKET } from '../config/shared.js';

/** The S3 key for a frontend artifact: frontend/<app>/<slug>-<sha7>-<env>.tar.gz.
 *  The <slug>-<sha7> stem matches the sibling backend image tag (tagPrefix + the
 *  same 7-char sha) so an artifact and its image share a greppable identity. */
export function artifactKey(app: FrontendAppKey, ref: SourceRef, sha: string, env: EnvKey): string {
  return `frontend/${app}/${tagPrefix(taggableRefOf(ref))}-${sha.slice(0, 7)}-${env}.tar.gz`;
}

export interface ArtifactMetadata {
  readonly 'uct-source-ref': string;
  readonly 'uct-commit-sha': string;
  readonly 'uct-version': string;
  readonly 'uct-built-at': string;
  readonly 'uct-built-by': string;
}

/** Provenance stamped on the S3 object — read back by the deploy/rollback picker
 *  (so rows show version + built-at) and applied to index.html at deploy time. */
export function artifactMetadata(
  idEnv: BuildIdentityEnv,
  builtAtIso: string,
  builtBy: string,
): ArtifactMetadata {
  return {
    'uct-source-ref': idEnv.UNITSYNC_SOURCE_REF,
    'uct-commit-sha': idEnv.UNITSYNC_COMMIT_SHA,
    'uct-version': idEnv.UNITSYNC_VERSION,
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

/**
 * File: backend/src/commands/deploy-frontend.ts
 * Purpose: Deploy a frontend app from a published immutable artifact: gate
 *   (deployEnabled + app configured) → preflight (assertAccount + HeadBucket +
 *   GetDistribution, before any download) → download/unpack → S3 sync
 *   (immutable assets, no-cache index.html, stale delete) → CloudFront
 *   /index.html invalidation. Structured result; throws only on unexpected AWS
 *   errors. Reported through the shared DeployReporter.
 * Consumers: backend/src/audit.ts, backend/src/control-tower.ts, cli/src/commands/rollback.ts, cli/src/ui/shell/run-deploy-from-artifact.ts
 * Feature: UnitSync deploy control tower — frontend deploy orchestration.
 */
import { rm } from 'node:fs/promises';
import type { AwsClients } from '../aws/clients.js';
import { assertAccount } from '../aws/clients.js';
import type { EnvConfig, FrontendAppKey } from '../config/environments.js';
import { ARTIFACTS_BUCKET, frontendApp } from '../config/environments.js';
import { headBucket, headObject, syncDir } from '../aws/s3.js';
import { assertDistribution, invalidateIndex, callerReference } from '../aws/cloudfront.js';
import { downloadAndUnpack } from '../aws/artifacts.js';
import { silentReporter, type DeployReporter } from '../reporter.js';
import { recordAudit, buildFrontendDeployAuditRecord } from '../audit.js';

export type FrontendFailedStage = 'gate' | 'preflight' | 'download' | 'sync' | 'invalidate';

export interface FrontendDeployResult {
  readonly key: FrontendAppKey;
  readonly ok: boolean;
  readonly bucket?: string;
  readonly distributionId?: string;
  readonly uploaded?: number;
  readonly deleted?: number;
  readonly invalidationId?: string;
  readonly failedStage?: FrontendFailedStage;
  readonly reason?: string;
}

/** Deploy a single app from an already-built artifact pulled from the shared
 *  artifacts bucket — gate/preflight/sync/invalidate with no source materialize
 *  or vite rebuild. The index.html stamp is read from the artifact's own S3
 *  metadata (written at build time by build/frontend-artifact.ts).
 *
 * Records ONE audit entry per call (UCT-5) regardless of outcome — the single
 * choke point for every from-artifact deploy caller (web Deploy, interactive
 * shell, and frontend rollback, which IS a from-artifact deploy of an older
 * key) so none of them can silently skip the audit trail. */
export async function deployFrontendFromArtifact(
  clients: AwsClients,
  env: EnvConfig,
  args: { readonly app: FrontendAppKey; readonly artifactKey: string },
  deps: { readonly reporter?: DeployReporter } = {},
): Promise<FrontendDeployResult> {
  const result = await deployFrontendFromArtifactImpl(clients, env, args, deps);
  recordAudit(
    buildFrontendDeployAuditRecord({ envKey: env.key, results: [result], artifact: args.artifactKey }),
  );
  return result;
}

async function deployFrontendFromArtifactImpl(
  clients: AwsClients,
  env: EnvConfig,
  args: { readonly app: FrontendAppKey; readonly artifactKey: string },
  deps: { readonly reporter?: DeployReporter } = {},
): Promise<FrontendDeployResult> {
  const reporter = deps.reporter ?? silentReporter();
  const { app: key, artifactKey } = args;

  // ── gate ──
  if (!env.frontends.deployEnabled) {
    return { key, ok: false, failedStage: 'gate', reason: `frontend deploy disabled for '${env.key}'` };
  }
  const app = frontendApp(env, key);
  if (!app) {
    return { key, ok: false, failedStage: 'gate', reason: `${key} frontend not provisioned yet` };
  }

  // ── preflight (before any download) ──
  reporter.stageStart('preflight', `Preflight ${key}`);
  try {
    reporter.stageProgress('preflight', `Preflight ${key}: verifying AWS account ${env.accountId}`);
    await assertAccount(clients, env);
    reporter.stageProgress('preflight', `Preflight ${key}: checking bucket ${app.bucket}`);
    await headBucket(clients, app.bucket);
    reporter.stageProgress('preflight', `Preflight ${key}: checking CloudFront ${app.distributionId}`);
    await assertDistribution(clients, app.distributionId);
    reporter.stageDone('preflight', `Preflight ${key}: ok`);
  } catch (e) {
    reporter.stageFailed('preflight', (e as Error).message);
    return { key, ok: false, failedStage: 'preflight', reason: (e as Error).message };
  }

  // ── download + unpack ──
  // outDir is assigned by downloadAndUnpack and then used all the way through
  // sync/invalidate below — the outer try/finally now STARTS here (rather than
  // after this block) so any throw between a successful downloadAndUnpack and
  // the end of the function (e.g. headObject throwing right after unpack) still
  // hits the finally and rm's outDir. Previously headObject's catch returned
  // before that finally existed, leaking the unpacked temp dir.
  let outDir: string | undefined;
  try {
    let stamp: string | null;
    try {
      reporter.stageStart('download', `Downloading artifact ${artifactKey}`);
      outDir = await downloadAndUnpack(clients, artifactKey);
      const { metadata } = await headObject(clients, ARTIFACTS_BUCKET, artifactKey);
      stamp = metadata['uct-version'] ?? null;
      reporter.stageDone('download', `Unpacked ${artifactKey}`);
    } catch (e) {
      reporter.stageFailed('download', (e as Error).message);
      return { key, ok: false, failedStage: 'download', reason: (e as Error).message };
    }
    const unpackedDir = outDir;

    // ── sync ──
    let synced: { uploaded: number; deleted: number };
    try {
      reporter.stageStart('sync', `Syncing ${key} → ${app.bucket}`);
      const syncOpts = stamp ? { indexMetadata: { 'uct-version': stamp } } : {};
      synced = await syncDir(clients, { dir: unpackedDir, bucket: app.bucket }, syncOpts);
      reporter.stageDone('sync', `${synced.uploaded} up · ${synced.deleted} stale deleted`);
    } catch (e) {
      reporter.stageFailed('sync', (e as Error).message);
      return { key, ok: false, failedStage: 'sync', bucket: app.bucket, reason: (e as Error).message };
    }

    // ── invalidate ──
    try {
      reporter.stageStart('invalidate', `Invalidating ${app.distributionId} /index.html`);
      const ref = callerReference(artifactKey, 0, Date.now().toString(36));
      const invalidationId = await invalidateIndex(clients, app.distributionId, ref);
      reporter.stageDone('invalidate', `invalidation ${invalidationId}`);
      return {
        key,
        ok: true,
        bucket: app.bucket,
        distributionId: app.distributionId,
        uploaded: synced.uploaded,
        deleted: synced.deleted,
        invalidationId,
      };
    } catch (e) {
      reporter.stageFailed('invalidate', (e as Error).message);
      return {
        key,
        ok: false,
        failedStage: 'invalidate',
        bucket: app.bucket,
        distributionId: app.distributionId,
        reason: (e as Error).message,
      };
    }
  } finally {
    if (outDir) await rm(outDir, { recursive: true, force: true });
  }
}

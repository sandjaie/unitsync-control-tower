/**
 * File: backend/src/commands/deploy-frontend.ts
 * Purpose: The frontend deploy sequence per selected app: gate (deployEnabled +
 *   app configured) → preflight (assertAccount + HeadBucket + GetDistribution,
 *   before any upload) → build (VITE_* baked, from the materialized ref) →
 *   S3 sync (immutable assets, no-cache index.html, stale delete) → CloudFront
 *   /index.html invalidation. Structured result per app; throws only on
 *   unexpected AWS errors. Reported through the shared DeployReporter.
 * Consumers: backend/src/audit.ts, backend/src/control-tower.ts, cli/src/commands/deploy-orchestration.ts, cli/src/commands/rollback.ts, cli/src/ui/shell/run-deploy-from-artifact.ts
 * Feature: UnitSync deploy control tower — frontend deploy orchestration.
 */
import { rm } from 'node:fs/promises';
import type { AwsClients } from '../aws/clients.js';
import { assertAccount } from '../aws/clients.js';
import type { EnvConfig, FrontendAppKey } from '../config/environments.js';
import { frontendApp } from '../config/environments.js';
import { headBucket, headObject, syncDir } from '../aws/s3.js';
import { assertDistribution, invalidateIndex, callerReference } from '../aws/cloudfront.js';
import { buildFrontendApp } from '../build/frontends.js';
import { materializeSourceRef, type SourceRef } from '../build/source-ref.js';
import { sourceRefToBuildEnv } from '../build/deployment-env.js';
import { frontendStampBody } from '../build/frontend-identity.js';
import { downloadAndUnpack } from '../aws/artifacts.js';
import { ARTIFACTS_BUCKET } from '../config/environments.js';
import { silentReporter, type DeployReporter } from '../reporter.js';
import { recordAudit, buildFrontendDeployAuditRecord } from '../audit.js';

export type FrontendFailedStage = 'gate' | 'preflight' | 'build' | 'sync' | 'invalidate';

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

export interface FrontendDeployInput {
  readonly apps: readonly FrontendAppKey[];
  readonly sourceRef: SourceRef;
}

/** Deploy each selected frontend app in sequence; one failure stops the run. */
export async function deployFrontends(
  clients: AwsClients,
  env: EnvConfig,
  input: FrontendDeployInput,
  deps: { readonly reporter?: DeployReporter } = {},
): Promise<FrontendDeployResult[]> {
  const reporter = deps.reporter ?? silentReporter();
  const results: FrontendDeployResult[] = [];
  // Per-run nonce, shared across every app in this run so `n` disambiguates
  // apps while two separate runs of the same ref never collide (see
  // callerReference). Computed in the orchestrator to keep callerReference pure.
  const runNonce = Date.now().toString(36);

  for (const [i, key] of input.apps.entries()) {
    // ── gate ──
    if (!env.frontends.deployEnabled) {
      results.push({ key, ok: false, failedStage: 'gate', reason: `frontend deploy disabled for '${env.key}'` });
      break;
    }
    const app = frontendApp(env, key);
    if (!app) {
      results.push({ key, ok: false, failedStage: 'gate', reason: `${key} frontend not provisioned yet` });
      break;
    }

    // ── preflight (before any upload) ──
    reporter.stageStart('build', `Preflight ${key}`);
    try {
      reporter.stageProgress('build', `Preflight ${key}: verifying AWS account ${env.accountId}`);
      await assertAccount(clients, env);
      reporter.stageProgress('build', `Preflight ${key}: checking bucket ${app.bucket}`);
      await headBucket(clients, app.bucket);
      reporter.stageProgress('build', `Preflight ${key}: checking CloudFront ${app.distributionId}`);
      await assertDistribution(clients, app.distributionId);
      // Close the preflight spinner before build reuses the 'build' stage —
      // otherwise its handle is orphaned and keeps ticking under the build
      // output (a stale "Preflight …" line bleeding into the build phase).
      reporter.stageDone('build', `Preflight ${key}: ok`);
    } catch (e) {
      reporter.stageFailed('build', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'preflight', reason: (e as Error).message });
      break;
    }

    // ── build ──
    let outDir: string;
    let stamp: string | null;
    try {
      const root = await materializeSourceRef(input.sourceRef);
      // One derivation feeds both the vite footer and the S3 stamp; the serial
      // loop means no cross-app env bleed.
      const buildEnv = await sourceRefToBuildEnv(input.sourceRef, root);
      reporter.stageStart('build', `Building ${key}`);
      outDir = await buildFrontendApp(root, app, buildEnv);
      reporter.stageDone('build', `Built ${key}`);
      // Best-effort: a pre-#963 worktree yields null → deploy proceeds unstamped.
      stamp = frontendStampBody(buildEnv, root);
    } catch (e) {
      reporter.stageFailed('build', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'build', reason: (e as Error).message });
      break;
    }

    // ── sync ──
    let synced: { uploaded: number; deleted: number };
    try {
      reporter.stageStart('sync', `Syncing ${key} → ${app.bucket}`);
      // Only pass indexMetadata when there's a stamp (exactOptionalPropertyTypes:
      // an explicit `undefined` isn't assignable to the optional field).
      const syncOpts = stamp ? { indexMetadata: { 'uct-version': stamp } } : {};
      synced = await syncDir(clients, { dir: outDir, bucket: app.bucket }, syncOpts);
      reporter.stageDone('sync', `${synced.uploaded} up · ${synced.deleted} stale deleted`);
    } catch (e) {
      reporter.stageFailed('sync', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'sync', bucket: app.bucket, reason: (e as Error).message });
      break;
    }

    // ── invalidate ──
    try {
      reporter.stageStart('invalidate', `Invalidating ${app.distributionId} /index.html`);
      const ref = callerReference(sourceRefSha(input.sourceRef), i, runNonce);
      const invalidationId = await invalidateIndex(clients, app.distributionId, ref);
      reporter.stageDone('invalidate', `invalidation ${invalidationId}`);
      results.push({
        key,
        ok: true,
        bucket: app.bucket,
        distributionId: app.distributionId,
        uploaded: synced.uploaded,
        deleted: synced.deleted,
        invalidationId,
      });
    } catch (e) {
      reporter.stageFailed('invalidate', (e as Error).message);
      results.push({
        key,
        ok: false,
        failedStage: 'invalidate',
        bucket: app.bucket,
        distributionId: app.distributionId,
        reason: (e as Error).message,
      });
      break;
    }
  }
  return results;
}

/** A short SHA for the caller reference; 'local' has none, use 'local'. */
function sourceRefSha(ref: SourceRef): string {
  return ref.kind === 'local' ? 'local' : ref.sha;
}

/** Deploy a single app from an already-built artifact pulled from the shared
 *  artifacts bucket — same gate/preflight/sync/invalidate as deployFrontends,
 *  but skips materialize+build entirely: downloadAndUnpack replaces them, and
 *  the index.html stamp is read back from the artifact's own S3 metadata
 *  (written at build time by build/frontend-artifact.ts) rather than recomputed.
 *
 * Records ONE audit entry per call (UCT-5) regardless of outcome — the single
 * choke point for every from-artifact deploy caller (the primary deploy/migrate
 * flow, the standalone "Deploy from artifact" menu action, and rollback, which
 * IS a from-artifact deploy of an older key) so none of them can silently skip
 * the audit trail the way only some of them used to. */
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
  reporter.stageStart('build', `Preflight ${key}`);
  try {
    reporter.stageProgress('build', `Preflight ${key}: verifying AWS account ${env.accountId}`);
    await assertAccount(clients, env);
    reporter.stageProgress('build', `Preflight ${key}: checking bucket ${app.bucket}`);
    await headBucket(clients, app.bucket);
    reporter.stageProgress('build', `Preflight ${key}: checking CloudFront ${app.distributionId}`);
    await assertDistribution(clients, app.distributionId);
    reporter.stageDone('build', `Preflight ${key}: ok`);
  } catch (e) {
    reporter.stageFailed('build', (e as Error).message);
    return { key, ok: false, failedStage: 'preflight', reason: (e as Error).message };
  }

  // ── download + unpack (replaces build) ──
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
      reporter.stageStart('build', `Downloading artifact ${artifactKey}`);
      outDir = await downloadAndUnpack(clients, artifactKey);
      const { metadata } = await headObject(clients, ARTIFACTS_BUCKET, artifactKey);
      stamp = metadata['uct-version'] ?? null;
      reporter.stageDone('build', `Unpacked ${artifactKey}`);
    } catch (e) {
      reporter.stageFailed('build', (e as Error).message);
      return { key, ok: false, failedStage: 'build', reason: (e as Error).message };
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

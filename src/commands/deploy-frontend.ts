/**
 * File: src/commands/deploy-frontend.ts
 * Purpose: The frontend deploy sequence per selected app: gate (deployEnabled +
 *   app configured) → preflight (assertAccount + HeadBucket + GetDistribution,
 *   before any upload) → build (VITE_* baked, from the materialized ref) →
 *   S3 sync (immutable assets, no-cache index.html, stale delete) → CloudFront
 *   /index.html invalidation. Structured result per app; throws only on
 *   unexpected AWS errors. Reported through the shared DeployReporter.
 * Consumers: index.ts (interactive deploy), audit.ts (FrontendDeployResult type), tests.
 * Feature: UnitSync deploy control tower — frontend deploy orchestration.
 */
import type { AwsClients } from '../aws/clients.js';
import { assertAccount } from '../aws/clients.js';
import type { EnvConfig, FrontendAppKey } from '../config/environments.js';
import { frontendApp } from '../config/environments.js';
import { headBucket, syncDir } from '../aws/s3.js';
import { assertDistribution, invalidateIndex, callerReference } from '../aws/cloudfront.js';
import { buildFrontendApp } from '../build/frontends.js';
import { materializeSourceRef, type SourceRef } from '../build/source-ref.js';
import { sourceRefToBuildEnv } from '../build/deployment-env.js';
import { frontendStampBody } from '../build/frontend-identity.js';
import { silentReporter, type DeployReporter } from '../ui/deploy-view/reporter.js';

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
      // loop means no cross-app env bleed. Spread into a plain record for the
      // build env param.
      const buildEnv = sourceRefToBuildEnv(input.sourceRef, root);
      reporter.stageStart('build', `Building ${key}`);
      outDir = await buildFrontendApp(root, app, { ...buildEnv });
      reporter.stageDone('build', `Built ${key}`);
      // Best-effort: a pre-#963 worktree yields null → deploy proceeds unstamped.
      stamp = await frontendStampBody(buildEnv, root);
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
      results.push({ key, ok: false, failedStage: 'invalidate', bucket: app.bucket, reason: (e as Error).message });
      break;
    }
  }
  return results;
}

/** A short SHA for the caller reference; 'local' has none, use 'local'. */
function sourceRefSha(ref: SourceRef): string {
  return ref.kind === 'local' ? 'local' : ref.sha;
}

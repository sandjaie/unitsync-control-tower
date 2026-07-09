/**
 * File: src/commands/deploy-orchestration.ts
 * Purpose: The shared, single-source-of-truth pieces of the gated deploy/migrate
 *   orchestration that BOTH command mode (index.ts's runAction) and interactive
 *   mode (ui/shell/Shell.tsx's runDeployOrMigrate) drive. The two entry points
 *   differ in how they run/render the backend rollout (command mode branches
 *   clackReporter vs the Ink deploy view; interactive always uses the Ink view) —
 *   the build→deploy→audit closure and the result renderers are identical and
 *   live here so they can't drift. They also differ on frontends: command mode
 *   (incl. `--ci`) calls deployFrontendsIfSafe here, which rebuilds via
 *   deploy-frontend.ts's deployFrontends; interactive mode only reuses the pure
 *   frontendsSafeToRun gate and deploys ticked frontends from an existing
 *   artifact instead (deployFrontendFromArtifact, no rebuild — an interactive
 *   `uct deploy` never builds inline).
 *   No deploy/migration/digest logic is reimplemented — this only assembles calls
 *   to deploy.ts / deploy-frontend.ts / audit.ts in the exact order both callers used.
 * Consumers: index.ts, ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — shared deploy orchestration.
 */

import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig, FrontendAppKey } from '../config/environments.js';
import { buildTargetsForSelection } from './build.js';
import { deployBackend, migrateOnly, type DeployResult } from './deploy.js';
import { deployFrontends, type FrontendDeployResult } from './deploy-frontend.js';
import type { DeployReporter } from '../ui/deploy-view/reporter.js';
import { sourceRefLabel, type SourceRef } from '../build/source-ref.js';
import { recordAudit, buildDeployAuditRecord, buildFrontendDeployAuditRecord } from '../audit.js';
import type { BuildTargetKey } from './build.js';
import * as p from '@clack/prompts';

/** A deploy/migrate plan — which of the three mutation kinds this run performs. */
export interface DeployPlan {
  readonly deployBackend: boolean;
  readonly runMigrate: boolean;
  readonly frontends: FrontendAppKey[];
}

/** Pure: which ECS/ECR images this plan must build before rolling. */
export function requiredBuildTargets(plan: DeployPlan): BuildTargetKey[] {
  return [
    ...(plan.deployBackend ? (['backend'] as const) : []),
    ...(plan.runMigrate ? (['flyway'] as const) : []),
  ];
}

/** Pure: the audit action label for a backend/migrate run. */
export function auditActionFor(plan: DeployPlan): 'deploy' | 'migrate' {
  return plan.deployBackend ? 'deploy' : 'migrate';
}

/**
 * Pure gate: may the frontends deploy? A frontends-only run is always safe; when
 * a backend/migrate was also ticked, only publish the UI once that rollout
 * actually completed (not failed, not detached) — never ship UI against a
 * backend/schema that wasn't rolled out or is still in flight on ECS.
 */
export function frontendsSafeToRun(plan: DeployPlan, backendOk: boolean): boolean {
  return (!plan.deployBackend && !plan.runMigrate) || backendOk;
}

/**
 * Build the reporter-driven deploy closure both callers hand to their view.
 * Builds the required images, extracts the immutable digest refs, rolls the
 * backend (or runs migrate-only), and records the audit trail on BOTH the
 * success and thrown paths (UCT-5). Identical to what index.ts/Shell.tsx each
 * inlined before this extraction.
 */
export function makeRunDeploy(
  clients: AwsClients,
  env: EnvConfig,
  plan: DeployPlan,
  sourceRef: SourceRef,
  pruneKeep: number,
): (reporter: DeployReporter) => Promise<DeployResult> {
  const auditAction = auditActionFor(plan);
  const requiredTargets = requiredBuildTargets(plan);
  return async (reporter: DeployReporter): Promise<DeployResult> => {
    const built = await buildTargetsForSelection(clients, env, requiredTargets, sourceRef, env.key, reporter);
    const backendRef = built.images.find((b) => b.target === 'backend')?.ref;
    const migrateRef = built.images.find((b) => b.target === 'flyway')?.ref;
    if (plan.deployBackend && !backendRef) throw new Error('build did not produce a backend image');
    if (plan.runMigrate && !migrateRef) throw new Error('build did not produce a flyway image');
    const auditImages = [backendRef, migrateRef].filter((ref): ref is string => Boolean(ref));
    try {
      const result = plan.deployBackend
        ? await deployBackend(clients, env, {
            runMigrate: plan.runMigrate,
            backendImage: backendRef ?? '',
            migrateImage: migrateRef ?? '',
            pruneKeep,
          }, { reporter })
        : await migrateOnly(clients, env, migrateRef ?? '', pruneKeep, { reporter });
      recordAudit(
        buildDeployAuditRecord({
          envKey: env.key,
          action: auditAction,
          result,
          images: auditImages,
          ...(built.gitSha ? { gitSha: built.gitSha } : {}),
          ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}),
        }),
      );
      return result;
    } catch (e) {
      // Thrown paths (in-flight refusal, register failure after a migration was
      // applied, …) are exactly what forensics needs recorded (UCT-5).
      recordAudit({
        env: env.key,
        action: auditAction,
        ok: false,
        images: auditImages,
        ...(built.gitSha ? { gitSha: built.gitSha } : {}),
        ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}),
        detail: `threw: ${(e as Error).message}`,
      });
      throw e;
    }
  };
}

/** Render a backend/migrate DeployResult and set a non-zero exit code on failure. */
export function renderDeployResult(result: DeployResult, deployedBackend: boolean): void {
  if (result.ok) {
    if (deployedBackend) p.log.success(`Deployed ${result.deployedTaskDef ?? ''} — smoke green.`);
    else p.log.success('Migration completed; no backend rollout attempted.');
    return;
  }
  p.log.error(
    `Deploy failed at '${result.failedStage}'.${result.rolledBackTo ? ` Rolled back to ${result.rolledBackTo}.` : ''}`,
  );
  process.exitCode = 1;
}

/** Render each frontend deploy result line. */
export function renderFrontendResults(results: FrontendDeployResult[]): void {
  for (const r of results) {
    if (r.ok) {
      p.log.success(
        `${r.key} → ${r.bucket}  ✓ synced (${r.uploaded ?? 0} up · ${r.deleted ?? 0} stale) · invalidated /index.html`,
      );
    } else {
      p.log.error(`${r.key} failed at ${r.failedStage}: ${r.reason}`);
    }
  }
}

/**
 * The frontend deploy step, gated on backend success. Frontends always report
 * through the plain clack reporter (any Ink deploy view is scoped to the backend
 * roll and has unmounted by now). Records the S3/CloudFront mutations to the
 * audit trail (UCT-5), and warns + sets exit 1 when skipped because the backend
 * didn't complete.
 */
export async function deployFrontendsIfSafe(
  clients: AwsClients,
  env: EnvConfig,
  plan: DeployPlan,
  sourceRef: SourceRef,
  backendOk: boolean,
  reporter: DeployReporter,
): Promise<void> {
  if (plan.frontends.length === 0) return;
  if (frontendsSafeToRun(plan, backendOk)) {
    const feResults = await deployFrontends(
      clients,
      env,
      { apps: plan.frontends, sourceRef },
      { reporter },
    );
    renderFrontendResults(feResults);
    recordAudit(
      buildFrontendDeployAuditRecord({
        envKey: env.key,
        results: feResults,
        sourceRefLabel: sourceRefLabel(sourceRef),
      }),
    );
  } else {
    p.log.warn(
      'Skipping frontend deploy — backend deploy did not complete successfully (or was detached). Re-run frontends after the backend succeeds.',
    );
    if (process.exitCode === undefined) process.exitCode = 1;
  }
}

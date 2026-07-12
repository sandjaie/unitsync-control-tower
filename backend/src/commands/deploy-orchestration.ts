/**
 * File: backend/src/commands/deploy-orchestration.ts
 * Purpose: The shared, single-source-of-truth pieces of the gated deploy/migrate
 *   orchestration that BOTH command-mode run-action-handlers and interactive
 *   run-deploy-or-migrate drive. The two entry points differ in how they
 *   run/render the backend rollout (command mode branches clackReporter vs the
 *   Ink deploy view; interactive always uses the Ink view) — the
 *   build→deploy→audit closure and the result renderers are identical and live
 *   here so they can't drift. They also differ on frontends: interactive mode
 *   reuses the pure frontendsSafeToRun gate and deploys ticked frontends from an
 *   existing artifact (deployFrontendFromArtifact — never builds inline).
 *   Command mode / `--ci` currently resolve `frontends: []` (UCT-18), so
 *   deployFrontendsIfSafe is a no-op until a non-interactive frontend selector
 *   lands; when that lands it will rebuild via deploy-frontend.ts.
 *   No deploy/migration/digest logic is reimplemented — this only assembles calls
 *   to deploy.ts / deploy-frontend.ts / audit.ts in the exact order both callers used.
 * Consumers: backend/src/control-tower.ts, cli/src/commands/deploy-orchestration.ts
 * Feature: UnitSync deploy control tower — shared deploy orchestration.
 */

import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig, FrontendAppKey } from '../config/environments.js';
import { buildTargetsForSelection, type BuildResult } from './build.js';
import { deployBackend, migrateOnly, type DeployResult } from './deploy.js';
import type { DeployReporter } from '../reporter.js';
import { sourceRefLabel, type SourceRef } from '../build/source-ref.js';
import { recordAudit, buildDeployAuditRecord } from '../audit.js';
import type { BuildTargetKey } from './build.js';
import {
  acceptPendingMigrationSafety,
  scanPendingMigrations,
} from './migration-safety.js';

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

/** Inline build+deploy may use only digests captured from that buildx run. */
export function assertInlineDeployDigestProvenance(built: BuildResult): void {
  const reused = built.images.filter((image) => image.digestSource !== 'buildx');
  if (reused.length > 0) {
    throw new Error(
      `Refusing inline deploy with reused ${reused.map((image) => image.target).join(', ')} image digest(s). ` +
        'Deploy the already-published release from the Deploy catalog instead.',
    );
  }
}

export interface DeployOrchestrationDeps {
  readonly buildTargetsForSelection: typeof buildTargetsForSelection;
  readonly runDeployWithBuiltImages: typeof runDeployWithBuiltImages;
}

const deployOrchestrationDeps: DeployOrchestrationDeps = {
  buildTargetsForSelection,
  runDeployWithBuiltImages,
};

/**
 * Build the reporter-driven deploy closure both callers hand to their view.
 * Builds the required images, extracts the immutable digest refs, rolls the
 * backend (or runs migrate-only), and records the audit trail on BOTH the
 * success and thrown paths (UCT-5). Identical to what run-action-handlers and
 * run-deploy-or-migrate each
 * inlined before this extraction.
 */
export function makeRunDeploy(
  clients: AwsClients,
  env: EnvConfig,
  plan: DeployPlan,
  sourceRef: SourceRef,
  pruneKeep: number,
  options: { readonly allowContractMigrations?: boolean } = {},
  deps: DeployOrchestrationDeps = deployOrchestrationDeps,
): (reporter: DeployReporter) => Promise<DeployResult> {
  const requiredTargets = requiredBuildTargets(plan);
  return async (reporter: DeployReporter): Promise<DeployResult> => {
    const built = await deps.buildTargetsForSelection(
      clients,
      env,
      requiredTargets,
      sourceRef,
      env.key,
      reporter,
    );
    assertInlineDeployDigestProvenance(built);
    let flywayTaskDefinitionArn: string | undefined;
    if (plan.runMigrate) {
      const migrateRef = built.images.find((image) => image.target === 'flyway')?.ref;
      if (!migrateRef) throw new Error('built release has no Flyway image');
      const safety = await scanPendingMigrations(clients, env, sourceRef, migrateRef, reporter);
      if (!acceptPendingMigrationSafety(
        safety,
        options.allowContractMigrations ?? false,
        reporter,
      )) {
        return { ok: false, failedStage: 'migration-safety' };
      }
      flywayTaskDefinitionArn = safety.flywayTaskDefinitionArn;
    }
    return deps.runDeployWithBuiltImages(clients, env, plan, built, pruneKeep, reporter, {
      ...(flywayTaskDefinitionArn ? { flywayTaskDefinitionArn } : {}),
    });
  };
}

/** Deploy an already-published backend/Flyway pair. The web Deploy page uses
 * this boundary so deploying a selected build never invokes Docker or npm. */
export async function runDeployWithBuiltImages(
  clients: AwsClients,
  env: EnvConfig,
  plan: DeployPlan,
  built: BuildResult,
  pruneKeep: number,
  reporter: DeployReporter,
  options: { readonly flywayTaskDefinitionArn?: string } = {},
): Promise<DeployResult> {
  const auditAction = auditActionFor(plan);
  const backendRef = built.images.find((image) => image.target === 'backend')?.ref;
  const migrateRef = built.images.find((image) => image.target === 'flyway')?.ref;
  if (plan.deployBackend && !backendRef) throw new Error('selected build has no backend image');
  if (plan.runMigrate && !migrateRef) throw new Error('selected build has no Flyway image');
  const auditImages = [backendRef, migrateRef].filter((ref): ref is string => Boolean(ref));
  try {
    const result = plan.deployBackend
      ? await deployBackend(clients, env, {
          runMigrate: plan.runMigrate,
          backendImage: backendRef ?? '',
          migrateImage: migrateRef ?? '',
          ...(options.flywayTaskDefinitionArn
            ? { flywayTaskDefinitionArn: options.flywayTaskDefinitionArn }
            : {}),
          pruneKeep,
        }, { reporter })
      : await migrateOnly(clients, env, migrateRef ?? '', pruneKeep, {
          reporter,
          ...(options.flywayTaskDefinitionArn
            ? { flywayTaskDefinitionArn: options.flywayTaskDefinitionArn }
            : {}),
        });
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
  } catch (error) {
    recordAudit({
      env: env.key,
      action: auditAction,
      ok: false,
      images: auditImages,
      ...(built.gitSha ? { gitSha: built.gitSha } : {}),
      ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}),
      detail: `threw: ${(error as Error).message}`,
    });
    throw error;
  }
}

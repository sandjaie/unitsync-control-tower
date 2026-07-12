/**
 * File: backend/src/control-tower.ts
 * Purpose: Application facade shared by the primary web console and fallback CLI.
 * Consumers: (none within backend/src+cli/src) — dispatched across the dist boundary
 *   by the web run manager and the fallback CLI, which the header checker does not scan.
 * Feature: UnitSync control tower shared backend.
 */

import { assertAccount, makeClients } from './aws/clients.js';
import {
  liveTaskDef,
  previousBackendRevision,
  pruneDeployTaskDefinitions,
  rollService,
  waitServiceStable,
} from './aws/ecs.js';
import { recordAudit } from './audit.js';
import { buildTargetsForSelection, type BuildResult } from './commands/build.js';
import { DEFAULT_PRUNE_KEEP } from './commands/deploy.js';
import { runDeployWithBuiltImages, type DeployPlan } from './commands/deploy-orchestration.js';
import { acceptPendingMigrationSafety, scanPendingMigrations } from './commands/migration-safety.js';
import { deployFrontendFromArtifact } from './commands/deploy-frontend.js';
import { artifactEnvSlug, resolveEnv, type EnvKey, type FrontendAppKey } from './config/environments.js';
import { resolveSourceRef, type SourceRefRequest } from './build/source-ref.js';
import { flywayTag } from './build/docker.js';
import { sourceRequestForBuildVersion } from './build/release-pair.js';
import { materializeSourceRef } from './build/source-ref.js';
import { resolvePublishedBuildPair } from './aws/ecr.js';
import { shortArn } from './format.js';
import type { DeployReporter } from './reporter.js';

export type ControlTowerAction =
  | 'build'
  | 'deploy'
  | 'migrate'
  | 'rollback'
  | 'prune'
  | 'build-cac'
  | 'build-platform'
  | 'deploy-cac'
  | 'deploy-platform';

export interface ControlTowerOperation {
  readonly action: ControlTowerAction;
  readonly allowContractMigrations?: boolean;
  readonly artifactKey?: string;
  readonly buildVersion?: string;
  /** Web operations intentionally allow only refs fetched from GitHub. Local
   * paths remain a fallback-CLI capability. */
  readonly source?: Exclude<SourceRefRequest, { readonly kind: 'local' }>;
}

interface ControlTowerOutcome {
  readonly ok: boolean;
  readonly detail: string;
  readonly outputs?: readonly ControlTowerBuildOutput[];
  readonly review?: ControlTowerReview;
}

export interface ControlTowerReview {
  readonly kind: 'contract-migrations';
  readonly findingCount: number;
}

export type ControlTowerBuildOutput =
  | {
      readonly kind: 'ecr-image';
      readonly target: 'backend' | 'flyway';
      readonly version: string;
      readonly digest: string;
      readonly ref: string;
    }
  | {
      readonly kind: 'frontend-artifact';
      readonly target: FrontendAppKey;
      readonly version: string;
      readonly artifactKey: string;
      readonly sizeBytes: number;
    };

/**
 * The shared application boundary. Interfaces choose rendering and confirmation;
 * this class owns the real operation and its safety invariants.
 */
export class ControlTowerBackend {
  readonly env;
  readonly clients;

  constructor(envKey: EnvKey = 'staging') {
    this.env = resolveEnv(envKey);
    this.clients = makeClients(this.env);
  }

  async run(operation: ControlTowerOperation, reporter: DeployReporter): Promise<ControlTowerOutcome> {
    await assertAccount(this.clients, this.env);
    const { action } = operation;
    switch (action) {
      case 'build': {
        const sourceRef = await resolveSourceRef(this.sourceRequest(operation));
        const result = await buildTargetsForSelection(
          this.clients,
          this.env,
          ['backend', 'flyway'],
          sourceRef,
          this.env.key,
          reporter,
        );
        return {
          ok: true,
          detail: `Built ${result.images.map((image) => image.target).join(', ')}.`,
          outputs: result.images.map((image) => ({
            kind: 'ecr-image',
            target: image.target,
            version: image.tag,
            digest: image.digest,
            ref: image.ref,
          })),
        };
      }
      case 'deploy':
        return this.deploy({ deployBackend: true, runMigrate: true, frontends: [] }, reporter, operation);
      case 'migrate':
        return this.deploy({ deployBackend: false, runMigrate: true, frontends: [] }, reporter, operation);
      case 'rollback':
        return this.rollback(reporter);
      case 'prune':
        return this.prune(reporter);
      case 'build-cac':
        return this.buildFrontend('cac', reporter, operation);
      case 'build-platform':
        return this.buildFrontend('platform', reporter, operation);
      case 'deploy-cac':
        return this.deployFrontend('cac', operation.artifactKey, reporter);
      case 'deploy-platform':
        return this.deployFrontend('platform', operation.artifactKey, reporter);
    }
  }

  private sourceRequest(operation: ControlTowerOperation): Exclude<SourceRefRequest, { readonly kind: 'local' }> {
    return operation.source ?? { kind: 'develop' };
  }

  private async buildFrontend(
    app: FrontendAppKey,
    reporter: DeployReporter,
    operation: ControlTowerOperation,
  ): Promise<ControlTowerOutcome> {
    const sourceRef = await resolveSourceRef(this.sourceRequest(operation));
    const result = await buildTargetsForSelection(this.clients, this.env, [app], sourceRef, this.env.key, reporter);
    return {
      ok: true,
      detail: `Built and uploaded the latest ${app} artifact.`,
      outputs: result.frontends.map((output) => ({
        kind: 'frontend-artifact',
        target: output.target,
        version: output.version,
        artifactKey: output.artifactKey,
        sizeBytes: output.sizeBytes,
      })),
    };
  }

  private async deployFrontend(
    app: FrontendAppKey,
    artifactKey: string | undefined,
    reporter: DeployReporter,
  ): Promise<ControlTowerOutcome> {
    const artifactEnv = artifactEnvSlug(this.env.key);
    if (!artifactKey || !artifactKey.startsWith(`frontend/${app}/${artifactEnv}/`) || !artifactKey.endsWith('.tar.gz')) {
      return { ok: false, detail: `Choose a valid ${app}/${this.env.key} artifact.` };
    }
    const result = await deployFrontendFromArtifact(
      this.clients,
      this.env,
      { app, artifactKey },
      { reporter },
    );
    return {
      ok: result.ok,
      detail: result.ok
        ? `Deployed ${app} from ${artifactKey}.`
        : `${app} deploy failed at ${result.failedStage}: ${result.reason ?? 'unknown error'}`,
    };
  }

  private async deploy(
    plan: DeployPlan,
    reporter: DeployReporter,
    operation: ControlTowerOperation,
  ): Promise<ControlTowerOutcome> {
    if (!operation.buildVersion) {
      return { ok: false, detail: 'Choose a published backend build version before deploying.' };
    }
    const sourceRef = await resolveSourceRef(sourceRequestForBuildVersion(operation.buildVersion));
    const pair = await resolvePublishedBuildPair(
      this.clients,
      this.env,
      operation.buildVersion,
      await flywayTag(await materializeSourceRef(sourceRef)),
    );
    const migrateRef = `${this.env.ecr.registry}/${this.env.ecr.migrateRepo}@${pair.migrateDigest}`;
    let flywayTaskDefinitionArn: string | undefined;
    if (plan.runMigrate) {
      const safety = await scanPendingMigrations(this.clients, this.env, sourceRef, migrateRef, reporter);
      flywayTaskDefinitionArn = safety.flywayTaskDefinitionArn;
      if (!acceptPendingMigrationSafety(
        safety,
        operation.allowContractMigrations ?? false,
        reporter,
        safety.findings.length,
      )) {
        return {
          ok: false,
          detail: `Review required for ${safety.findings.length} contract-migration finding(s).`,
          review: { kind: 'contract-migrations', findingCount: safety.findings.length },
        };
      }
    }
    const built: BuildResult = {
      images: [
        {
          target: 'backend',
          tag: pair.version,
          digest: pair.backendDigest,
          digestSource: 'ecr-tag',
          ref: `${this.env.ecr.registry}/${this.env.ecr.backendRepo}@${pair.backendDigest}`,
        },
        {
          target: 'flyway',
          tag: pair.version,
          digest: pair.migrateDigest,
          digestSource: 'ecr-tag',
          ref: migrateRef,
        },
      ],
      frontends: [],
      ...(sourceRef.kind === 'local' ? {} : { gitSha: sourceRef.sha }),
      sourceRef,
    };
    const result = await runDeployWithBuiltImages(
      this.clients,
      this.env,
      plan,
      built,
      DEFAULT_PRUNE_KEEP,
      reporter,
      { ...(flywayTaskDefinitionArn ? { flywayTaskDefinitionArn } : {}) },
    );
    return {
      ok: result.ok,
      detail: result.ok
        ? (plan.deployBackend ? `Deployed ${result.deployedTaskDef ?? 'backend'}; smoke green.` : 'Migration completed.')
        : `Failed at ${result.failedStage ?? 'unknown stage'}.`,
    };
  }

  private async rollback(reporter: DeployReporter): Promise<ControlTowerOutcome> {
    const live = await liveTaskDef(this.clients, this.env);
    const target = await previousBackendRevision(this.clients, this.env, live);
    if (!target) return { ok: false, detail: 'No previous ACTIVE backend revision exists.' };

    reporter.stageStart('roll', `Rolling back to ${shortArn(target)}`);
    let verified = false;
    try {
      await rollService(this.clients, this.env, target);
      await waitServiceStable(this.clients, this.env);
      verified = (await liveTaskDef(this.clients, this.env)) === target;
    } catch (error) {
      reporter.stageFailed('roll', error instanceof Error ? error.message : String(error));
    }
    recordAudit({
      env: this.env.key,
      action: 'rollback',
      ok: verified,
      preDeployLive: live,
      rolledBackTo: target,
      detail: verified ? 'revert verified' : 'revert did NOT verify',
    });
    if (verified) reporter.stageDone('roll', `Rolled back to ${shortArn(target)} ✔`);
    else reporter.stageFailed('roll', `Rollback to ${shortArn(target)} did not verify.`);
    return { ok: verified, detail: verified ? `Rolled back to ${shortArn(target)}.` : 'Rollback did not verify.' };
  }

  private async prune(reporter: DeployReporter): Promise<ControlTowerOutcome> {
    reporter.stageStart('prune', `Pruning task definitions; keeping ${DEFAULT_PRUNE_KEEP}`);
    try {
      const results = await pruneDeployTaskDefinitions(this.clients, this.env, DEFAULT_PRUNE_KEEP);
      const total = results.reduce((sum, result) => sum + result.deregistered.length, 0);
      recordAudit({
        env: this.env.key,
        action: 'prune',
        ok: true,
        detail: `keep ${DEFAULT_PRUNE_KEEP}; deregistered ${total}`,
      });
      reporter.stageDone('prune', total ? `Pruned ${total} stale revision(s).` : '');
      return { ok: true, detail: `Pruned ${total} stale revision(s).` };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      recordAudit({ env: this.env.key, action: 'prune', ok: false, detail });
      reporter.stageFailed('prune', detail);
      return { ok: false, detail };
    }
  }
}

/**
 * File: cli/src/commands/deploy-orchestration.ts
 * Purpose: CLI rendering and frontend follow-up around shared backend deploy orchestration.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/run-deploy-or-migrate.ts
 * Feature: UnitSync control tower fallback CLI.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../backend/src/config/environments.js';
import {
  frontendsSafeToRun,
  makeRunDeploy,
  type DeployPlan,
} from '../../../backend/src/commands/deploy-orchestration.js';
import { deployFrontends, type FrontendDeployResult } from '../../../backend/src/commands/deploy-frontend.js';
import { buildFrontendDeployAuditRecord, recordAudit } from '../../../backend/src/audit.js';
import { sourceRefLabel, type SourceRef } from '../../../backend/src/build/source-ref.js';
import type { DeployReporter } from '../../../backend/src/reporter.js';
import type { DeployResult } from '../../../backend/src/commands/deploy.js';

export { frontendsSafeToRun, makeRunDeploy, type DeployPlan };

export function renderDeployResult(result: DeployResult, deployedBackend: boolean): void {
  if (result.ok) {
    if (deployedBackend) p.log.success(`Deployed ${result.deployedTaskDef ?? ''} — smoke green.`);
    else p.log.success('Migration completed; no backend rollout attempted.');
    return;
  }
  p.log.error(`Deploy failed at '${result.failedStage}'.${result.rolledBackTo ? ` Rolled back to ${result.rolledBackTo}.` : ''}`);
  process.exitCode = 1;
}

function renderFrontendResults(results: FrontendDeployResult[]): void {
  for (const result of results) {
    if (result.ok) {
      p.log.success(`${result.key} → ${result.bucket}  ✓ synced (${result.uploaded ?? 0} up · ${result.deleted ?? 0} stale) · invalidated /index.html`);
    } else {
      p.log.error(`${result.key} failed at ${result.failedStage}: ${result.reason}`);
    }
  }
}

export async function deployFrontendsIfSafe(
  clients: AwsClients,
  env: EnvConfig,
  plan: DeployPlan,
  sourceRef: SourceRef,
  backendOk: boolean,
  reporter: DeployReporter,
): Promise<void> {
  if (plan.frontends.length === 0) return;
  if (!frontendsSafeToRun(plan, backendOk)) {
    p.log.warn('Skipping frontend deploy — backend deploy did not complete successfully (or was detached).');
    if (process.exitCode === undefined) process.exitCode = 1;
    return;
  }
  const results = await deployFrontends(clients, env, { apps: plan.frontends, sourceRef }, { reporter });
  renderFrontendResults(results);
  recordAudit(buildFrontendDeployAuditRecord({
    envKey: env.key,
    results,
    sourceRefLabel: sourceRefLabel(sourceRef),
  }));
}

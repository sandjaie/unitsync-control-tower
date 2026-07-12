/**
 * File: cli/src/commands/deploy-orchestration.ts
 * Purpose: CLI rendering around shared backend deploy orchestration.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/run-deploy-or-migrate.ts
 * Feature: UnitSync control tower fallback CLI.
 */

import * as p from '@clack/prompts';
import {
  frontendsSafeToRun,
  makeRunDeploy,
  type DeployPlan,
} from '../../../backend/src/commands/deploy-orchestration.js';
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

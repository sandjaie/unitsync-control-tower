/**
 * File: cli/src/ui/shell/run-deploy-or-migrate.ts
 * Purpose: Deploy/migrate action leaf for the interactive shell. It preserves
 *   the existing backend deploy view lifecycle and the artifact-only frontend
 *   deploy behavior used by interactive deploy plans.
 * Consumers: cli/src/ui/shell/dispatch-resolved-action.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import { DEFAULT_PRUNE_KEEP } from '../../../../backend/src/commands/deploy.js';
import type { EnvConfig, FrontendAppKey } from '../../../../backend/src/config/environments.js';
import type { SourceRef } from '../../../../backend/src/build/source-ref.js';
import type { ParsedArgs } from '../../cli/args.js';
import {
  makeRunDeploy,
  renderDeployResult,
  frontendsSafeToRun,
  type DeployPlan,
} from '../../commands/deploy-orchestration.js';
import { runDeployView } from '../deploy-view/run.js';
import { runDeployFromArtifact } from './run-deploy-from-artifact.js';

/** The gated deploy/migrate sequence for interactive mode. The migration-safety
 * gate + the reporter/Ink-view selection live here (interactive always uses the
 * live Ink deploy view); the build→deploy→audit closure and the result
 * renderers come from the shared commands/deploy-orchestration module that
 * command-mode run-action-handlers also uses — so the backend/migrate sequence
 * has one source of truth and can't drift.
 *
 * Frontends are the one place interactive mode diverges from command mode: any
 * app ticked on the deploy plan is deployed via the artifact path (pick
 * artifact → deployFrontendFromArtifact, the same flow the standalone "Deploy
 * frontend from artifact" menu action uses) rather than a rebuild — the
 * operator never wants an interactive `uct deploy` to build inline. Command
 * mode / `--ci` currently leave `frontends: []` (UCT-18), so run-action-handlers'
 * deployFrontendsIfSafe call is a no-op until a non-interactive selector lands.
 * Returns the first app with no artifact (if any), so the shell can seed the
 * empty-artifact → Go-to-Build hand-off exactly like the deployArtifact leaf. */
export async function runDeployOrMigrate(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
  plan: DeployPlan,
  opts: ParsedArgs,
): Promise<{ readonly emptyArtifactApp?: FrontendAppKey }> {
  const pruneKeep = opts.keep ?? DEFAULT_PRUNE_KEEP;
  let backendOk = true;

  if (plan.deployBackend || plan.runMigrate) {
    const runDeploy = makeRunDeploy(clients, env, plan, sourceRef, pruneKeep, {
      allowContractMigrations: opts.allowContractMigrations,
    });
    const outcome = await runDeployView(env.label, runDeploy);
    if (outcome.detached) {
      p.log.info('Detached — the deploy continues on ECS. Use "logs"/"status" to watch it.');
      void outcome.deploy.catch(() => {});
      backendOk = false;
    } else {
      backendOk = outcome.result.ok;
      renderDeployResult(outcome.result, plan.deployBackend);
    }
  }

  if (plan.frontends.length === 0) return {};
  if (!frontendsSafeToRun(plan, backendOk)) {
    p.log.warn(
      'Skipping frontend deploy — backend deploy did not complete successfully (or was detached). Re-run frontends after the backend succeeds.',
    );
    if (process.exitCode === undefined) process.exitCode = 1;
    return {};
  }
  for (const app of plan.frontends) {
    const outcome = await runDeployFromArtifact(clients, env, app);
    if (outcome === 'empty') return { emptyArtifactApp: app };
  }
  return {};
}

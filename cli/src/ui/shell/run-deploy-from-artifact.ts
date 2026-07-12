/**
 * File: cli/src/ui/shell/run-deploy-from-artifact.ts
 * Purpose: Deploy-from-artifact action leaf for the interactive shell. It lists
 *   env-scoped frontend artifacts, delegates selection to the shared picker,
 *   and deploys the chosen immutable artifact without rebuilding.
 * Consumers: cli/src/ui/shell/dispatch-resolved-action.ts, cli/src/ui/shell/run-deploy-or-migrate.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import { listArtifacts } from '../../../../backend/src/aws/artifacts.js';
import { deployFrontendFromArtifact } from '../../../../backend/src/commands/deploy-frontend.js';
import type { EnvConfig, FrontendAppKey } from '../../../../backend/src/config/environments.js';
import { artifactPickerRows } from '../../commands/artifact-rows.js';
import { clackReporter } from '../deploy-view/reporter.js';
import { runListPicker } from '../list-picker/run.js';

/** Deploy-from-artifact leaf: list the app's env-filtered artifacts, let the
 * operator pick one via the shared list-picker, then deploy it — no build.
 * An empty list resolves to `'empty'` instead of prompting here: runShell
 * re-enters the selection Ink app on the emptyArtifact screen so the "Go to
 * Build" hand-off is a stack navigation, not an inline build call. */
export async function runDeployFromArtifact(
  clients: AwsClients,
  env: EnvConfig,
  app: FrontendAppKey,
): Promise<'empty' | 'done'> {
  const rows = await listArtifacts(clients, app, env.key);
  if (rows.length === 0) return 'empty';
  const picked = await runListPicker({
    title: `Deploy ${app} from artifact → ${env.label}`,
    rows: artifactPickerRows(rows, Date.now()),
    mode: 'single',
  });
  const artifactKey = picked.confirmed ? picked.ids[0] : undefined;
  if (!artifactKey) {
    p.cancel('Deploy from artifact cancelled.');
    return 'done';
  }
  const result = await deployFrontendFromArtifact(clients, env, { app, artifactKey }, { reporter: clackReporter() });
  if (result.ok) {
    p.log.success(`Deployed ${app} from ${artifactKey} ✔`);
  } else {
    p.log.error(`Deploy from artifact failed at ${result.failedStage}: ${result.reason ?? 'unknown error'}`);
    process.exitCode = 1;
  }
  return 'done';
}

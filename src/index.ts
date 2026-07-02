#!/usr/bin/env node
/**
 * File: src/index.ts
 * Purpose: Entry point for `uct` (UnitSync Control Tower). Resolves the target
 *   environment, guards the AWS account, and either runs the interactive
 *   wizard (default) or a single command (uct <action> [--env staging]).
 * Consumers: the `uct` bin.
 * Feature: UnitSync deploy control tower — entry point.
 */

import * as p from '@clack/prompts';
import { resolveEnv, type EnvKey } from './config/environments.js';
import { makeClients, assertAccount } from './aws/clients.js';
import { banner } from './ui/theme.js';
import { pickAction, pickBuildTargets, pickDeployPlan, confirmDeploy } from './ui/wizard.js';
import { buildBackendImages } from './commands/build.js';
import { deployBackend } from './commands/deploy.js';
import { showStatus } from './commands/status.js';
import { showLogs } from './commands/logs.js';
import { runDoctor } from './commands/doctor.js';
import { rollbackBackend } from './commands/rollback.js';

/** Minimal arg parsing: `uct [action] [--env staging] [--repo /path]`. */
function parseArgs(argv: string[]): { action?: string; env: EnvKey; repo?: string } {
  const args = argv.slice(2);
  let env: EnvKey = 'staging';
  let repo: string | undefined;
  let action: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--env') env = (args[++i] as EnvKey) ?? 'staging';
    else if (a?.startsWith('--env=')) env = a.slice('--env='.length) as EnvKey;
    else if (a === '--repo') repo = args[++i];
    else if (a?.startsWith('--repo=')) repo = a.slice('--repo='.length);
    else if (!a?.startsWith('-')) action = a;
  }
  return { ...(action ? { action } : {}), env, ...(repo ? { repo } : {}) };
}

async function main(): Promise<void> {
  const { action, env: envKey, repo } = parseArgs(process.argv);
  const env = resolveEnv(envKey); // throws clearly for prod / unknown

  const clients = makeClients(env);
  await assertAccount(clients, env); // fail fast on wrong account / no login

  // Command mode — run one action and exit.
  if (action) {
    await runAction(action, clients, env, repo);
    return;
  }

  // Interactive mode.
  process.stdout.write(banner(env.label));
  p.intro('UnitSync Control Tower');
  // eslint-disable-next-line no-constant-condition
  for (;;) {
    const choice = await pickAction();
    if (choice === 'quit') break;
    await runAction(choice, clients, env, repo);
  }
  p.outro('Tower out.');
}

/** Dispatch one action (shared by interactive + command mode). */
async function runAction(
  action: string,
  clients: ReturnType<typeof makeClients>,
  env: ReturnType<typeof resolveEnv>,
  repo: string | undefined,
): Promise<void> {
  switch (action) {
    case 'status':
      await showStatus(clients, env);
      break;
    case 'logs':
      await showLogs(clients, env);
      break;
    case 'doctor':
      await runDoctor(clients, env);
      break;
    case 'rollback':
      await rollbackBackend(clients, env);
      break;
    case 'build': {
      const targets = await pickBuildTargets();
      if (targets.length === 0) {
        p.log.info('No backend/flyway targets selected (frontends build locally; deploy is infra-gated).');
        break;
      }
      const built = await buildBackendImages(clients, env, targets, repo);
      p.log.success(`Built + pushed: ${built.map((b) => `${b.target}@${b.digest.slice(0, 15)}…`).join(', ')}`);
      break;
    }
    case 'deploy': {
      const plan = await pickDeployPlan();
      if (!plan.deployBackend && !plan.runMigrate) {
        p.log.info('Nothing selected to deploy.');
        break;
      }
      if (!(await confirmDeploy(env.label))) {
        p.cancel('Deploy cancelled.');
        break;
      }
      // Deploy always builds fresh images so the rolled digest matches HEAD.
      const built = await buildBackendImages(clients, env, ['backend', 'flyway'], repo);
      const backendRef = built.find((b) => b.target === 'backend')?.ref;
      const migrateRef = built.find((b) => b.target === 'flyway')?.ref;
      if (!backendRef || !migrateRef) throw new Error('build did not produce both images');

      const result = await deployBackend(clients, env, {
        runMigrate: plan.runMigrate,
        backendImage: backendRef,
        migrateImage: migrateRef,
      });
      if (result.ok) p.log.success(`Deployed ${result.deployedTaskDef ?? ''} — smoke green.`);
      else p.log.error(`Deploy failed at '${result.failedStage}'.${result.rolledBackTo ? ` Rolled back to ${result.rolledBackTo}.` : ''}`);
      break;
    }
    default:
      p.log.error(`Unknown action '${action}'. Try: deploy build status logs doctor rollback`);
  }
}

main().catch((err) => {
  p.log.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

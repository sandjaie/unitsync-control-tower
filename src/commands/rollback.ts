/**
 * File: src/commands/rollback.ts
 * Purpose: Manually roll the backend service back to its previous ACTIVE
 *   task-def revision (operator escape hatch — distinct from the automatic
 *   circuit-breaker + smoke-failure reverts in the deploy path).
 * Consumers: the interactive menu + `rollback` command.
 * Feature: UnitSync deploy control tower — manual rollback.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import {
  liveTaskDef,
  previousBackendRevision,
  rollService,
  waitServiceStable,
} from '../aws/ecs.js';
import { shortArn } from '../ui/format.js';
import { recordAudit } from '../audit.js';

/** Roll the service back one revision, with a confirm gate unless assumeYes. */
export async function rollbackBackend(
  clients: AwsClients,
  env: EnvConfig,
  assumeYes = false,
): Promise<void> {
  const live = await liveTaskDef(clients, env);
  const prev = await previousBackendRevision(clients, env, live);
  if (!prev) {
    p.log.error('No previous ACTIVE revision to roll back to.');
    process.exitCode = 1;
    return;
  }

  if (!assumeYes) {
    const go = await p.confirm({
      message: `Roll ${env.label} backend from ${shortArn(live)} → ${shortArn(prev)}?`,
      initialValue: false,
    });
    if (p.isCancel(go) || !go) {
      p.cancel('Rollback cancelled.');
      return;
    }
  }

  const s = p.spinner();
  s.start(`Rolling back to ${shortArn(prev)}`);
  let verified: boolean;
  try {
    await rollService(clients, env, prev);
    await waitServiceStable(clients, env);
    verified = (await liveTaskDef(clients, env)) === prev;
  } catch {
    verified = false;
  }
  recordAudit({
    timestamp: new Date().toISOString(),
    env: env.key,
    action: 'rollback',
    ok: verified,
    preDeployLive: live,
    rolledBackTo: prev,
    detail: verified ? 'revert verified' : 'revert did NOT verify',
  });
  if (verified) {
    s.stop(`Rolled back to ${shortArn(prev)} ✔`);
  } else {
    // Don't print a green checkmark we couldn't verify (M5).
    s.stop(`Rollback to ${shortArn(prev)} did NOT verify — check the service state now.`, 1);
    process.exitCode = 1;
  }
}

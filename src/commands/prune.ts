/**
 * File: src/commands/prune.ts
 * Purpose: Operator command to deregister stale ECS task-definition revisions
 *   for the backend and Flyway families while keeping a safe recent window.
 * Consumers: the interactive menu + `prune` command.
 * Feature: UnitSync deploy control tower — task-definition hygiene.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import { pruneDeployTaskDefinitions } from '../aws/ecs.js';
import { recordAudit } from '../audit.js';

/** Deregister old ACTIVE task-def revisions after a confirmation gate. */
export async function pruneTaskDefinitions(
  clients: AwsClients,
  env: EnvConfig,
  keep: number,
  assumeYes = false,
): Promise<void> {
  if (!Number.isInteger(keep) || keep < 2) {
    throw new Error(`--keep must be an integer >= 2; got ${keep}`);
  }

  if (!assumeYes) {
    const go = await p.confirm({
      message: `Deregister old ${env.label} backend/Flyway task-definition revisions, keeping newest ${keep} per family?`,
      initialValue: false,
    });
    if (p.isCancel(go) || !go) {
      p.cancel('Prune cancelled.');
      return;
    }
  }

  const s = p.spinner();
  s.start(`Pruning task-definition revisions (keep ${keep})`);
  let results;
  try {
    results = await pruneDeployTaskDefinitions(clients, env, keep);
  } catch (e) {
    s.stop(`Prune failed: ${(e as Error).message}`, 1);
    recordAudit({
      timestamp: new Date().toISOString(),
      env: env.key,
      action: 'prune',
      ok: false,
      detail: `keep ${keep}; failed: ${(e as Error).message}`,
    });
    throw e;
  }
  const total = results.reduce((sum, result) => sum + result.deregistered.length, 0);
  recordAudit({
    timestamp: new Date().toISOString(),
    env: env.key,
    action: 'prune',
    ok: true,
    detail: `keep ${keep}; deregistered ${total} (${results
      .map((r) => `${r.family}:${r.deregistered.length}`)
      .join(', ')})`,
  });
  s.stop(`Pruned ${total} stale revision(s); kept newest ${keep} per family ✔`);
}

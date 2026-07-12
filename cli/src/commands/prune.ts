/**
 * File: cli/src/commands/prune.ts
 * Purpose: Operator command to deregister stale ECS task-definition revisions
 *   for the backend and Flyway families while keeping a safe recent window.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/dispatch-resolved-action.ts
 * Feature: UnitSync deploy control tower — task-definition hygiene; Phase 3
 *   interactive multi-select deselect-to-rescue picker.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../backend/src/config/environments.js';
import {
  pruneDeployTaskDefinitions,
  pruneCandidates,
  deregisterTaskDefinitions,
  liveTaskDef,
  type FamilyPrunePlan,
} from '../../../backend/src/aws/ecs.js';
import { recordAudit } from '../../../backend/src/audit.js';
import { runListPicker } from '../ui/list-picker/run.js';
import type { PickerRow } from '../ui/list-picker/list-picker-state.js';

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
      env: env.key,
      action: 'prune',
      ok: false,
      detail: `keep ${keep}; failed: ${(e as Error).message}`,
    });
    throw e;
  }
  const total = results.reduce((sum, result) => sum + result.deregistered.length, 0);
  recordAudit({
    env: env.key,
    action: 'prune',
    ok: true,
    detail: `keep ${keep}; deregistered ${total} (${results
      .map((r) => `${r.family}:${r.deregistered.length}`)
      .join(', ')})`,
  });
  s.stop(`Pruned ${total} stale revision(s); kept newest ${keep} per family ✔`);
}

/** Map prune plans to picker rows: doomed revisions are pre-checked and
 *  selectable (Space deselects to RESCUE); kept revisions are locked with a
 *  KEPT badge; the live revision is locked with a LIVE badge. Shown per family,
 *  kept rows first for context, then the doomed rows. */
export function prunePickerRows(plans: FamilyPrunePlan[], liveArn: string): PickerRow[] {
  const rows: PickerRow[] = [];
  for (const plan of plans) {
    for (const arn of plan.kept) {
      rows.push({
        id: arn,
        label: shortRev(arn),
        badges: [arn === liveArn ? 'LIVE' : 'KEPT'],
        selectable: false,
        selected: false,
      });
    }
    for (const arn of plan.wouldDeregister) {
      rows.push({ id: arn, label: shortRev(arn), badges: [plan.family], selectable: true, selected: true });
    }
  }
  return rows;
}

/** `family:revision` → `rev N` for display. */
function shortRev(arn: string): string {
  return `rev ${arn.slice(arn.lastIndexOf(':') + 1)}`;
}

/** Interactive prune: review the computed stale set, deselect any to rescue,
 *  Enter deregisters exactly the still-selected set. Same confirm + audit. */
export async function pruneTaskDefinitionsInteractive(
  clients: AwsClients,
  env: EnvConfig,
  keep: number,
): Promise<void> {
  if (!Number.isInteger(keep) || keep < 2) {
    throw new Error(`--keep must be an integer >= 2; got ${keep}`);
  }
  const plans = await pruneCandidates(clients, env, keep);
  if (!plans.some((pl) => pl.wouldDeregister.length > 0)) {
    p.log.info(`Nothing to prune; already within the newest ${keep} per family.`);
    return;
  }
  const live = await liveTaskDef(clients, env);
  const picked = await runListPicker({
    title: `Prune → ${env.label} task-def revisions`,
    rows: prunePickerRows(plans, live),
    mode: 'multi',
  });
  if (!picked.confirmed) {
    p.cancel('Prune cancelled.');
    return;
  }
  if (picked.ids.length === 0) {
    p.log.info('Nothing selected — no revisions deregistered.');
    return;
  }
  const go = await p.confirm({
    message: `Deregister ${picked.ids.length} selected ${env.label} revision(s)?`,
    initialValue: false,
  });
  if (p.isCancel(go) || !go) {
    p.cancel('Prune cancelled.');
    return;
  }
  const s = p.spinner();
  s.start(`Deregistering ${picked.ids.length} revision(s)`);
  let results;
  try {
    results = await deregisterTaskDefinitions(clients, env, picked.ids);
  } catch (e) {
    s.stop(`Prune failed: ${(e as Error).message}`, 1);
    recordAudit({ env: env.key, action: 'prune', ok: false, detail: `interactive; failed: ${(e as Error).message}` });
    throw e;
  }
  const total = results.reduce((sum, r) => sum + r.deregistered.length, 0);
  recordAudit({
    env: env.key,
    action: 'prune',
    ok: true,
    detail: `interactive; deregistered ${total} (${results.map((r) => `${r.family}:${r.deregistered.length}`).join(', ')})`,
  });
  s.stop(`Deregistered ${total} revision(s) ✔`);
}

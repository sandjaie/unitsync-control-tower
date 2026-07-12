/**
 * File: cli/src/commands/rollback.ts
 * Purpose: Manually roll the backend service back to its previous ACTIVE
 *   task-def revision (operator escape hatch — distinct from the automatic
 *   circuit-breaker + smoke-failure reverts in the deploy path). Also offers
 *   an interactive single-select picker over ANY ACTIVE revision (Phase 3),
 *   not just the immediately-previous one. rollbackFrontendInteractive is the
 *   frontend counterpart: rollback IS deploying an older artifact, so it picks
 *   an artifact and hands off to the existing deployFrontendFromArtifact.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/dispatch-resolved-action.ts
 * Feature: UnitSync deploy control tower — manual rollback.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import type { EnvConfig, FrontendAppKey } from '../../../backend/src/config/environments.js';
import { frontendApp } from '../../../backend/src/config/environments.js';
import {
  liveTaskDef,
  previousBackendRevision,
  rollService,
  waitServiceStable,
  activeBackendRevisions,
  type RevisionRow,
} from '../../../backend/src/aws/ecs.js';
import { shortArn } from '../ui/format.js';
import { recordAudit } from '../../../backend/src/audit.js';
import { relativeAge } from '../ui/dashboard/snapshot-diff.js';
import { runListPicker } from '../ui/list-picker/run.js';
import type { PickerRow } from '../ui/list-picker/list-picker-state.js';
import { headObject } from '../../../backend/src/aws/s3.js';
import { listArtifacts, liveArtifactKey } from '../../../backend/src/aws/artifacts.js';
import { rollbackArtifactRows } from './artifact-rows.js';
import { deployFrontendFromArtifact } from '../../../backend/src/commands/deploy-frontend.js';
import { clackReporter } from '../ui/deploy-view/reporter.js';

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

  await rollAndVerify(clients, env, live, prev);
}

/** Map ACTIVE backend revisions to picker rows: the live row is locked (you
 *  cannot roll back to what is already live), the newest NON-live row is the
 *  pre-selected default target, and each row shows LIVE / sha / age badges. */
export function rollbackPickerRows(revs: RevisionRow[], nowMs: number): PickerRow[] {
  const firstNonLive = revs.find((r) => !r.isLive)?.arn;
  return revs.map((r) => ({
    id: r.arn,
    label: `rev ${r.revision}`,
    badges: [
      ...(r.isLive ? ['LIVE'] : []),
      r.imageSha ?? '—',
      r.registeredAt ? relativeAge(r.registeredAt, nowMs) : '—',
    ],
    selectable: !r.isLive,
    selected: r.arn === firstNonLive,
  }));
}

const FORWARD_ONLY_NOTE =
  'DB is forward-only — the target must be schema-compatible with the ' +
  'already-migrated DB. UCT does not roll back the DB.';

/** Interactive rollback: pick ANY ACTIVE backend revision from a navigable
 *  list, then run the SAME confirm + roll + verify + audit as rollbackBackend. */
export async function rollbackBackendInteractive(
  clients: AwsClients,
  env: EnvConfig,
): Promise<void> {
  const revs = await activeBackendRevisions(clients, env);
  if (!revs.some((r) => !r.isLive)) {
    p.log.error('No previous ACTIVE revision to roll back to.');
    process.exitCode = 1;
    return;
  }
  const picked = await runListPicker({
    title: `Rollback → ${env.label} backend`,
    rows: rollbackPickerRows(revs, Date.now()),
    mode: 'single',
    note: FORWARD_ONLY_NOTE,
  });
  const target = picked.confirmed ? picked.ids[0] : undefined;
  if (!target) {
    p.cancel('Rollback cancelled.');
    return;
  }
  const live = revs.find((r) => r.isLive)?.arn ?? (await liveTaskDef(clients, env));
  await rollToTarget(clients, env, live, target);
}

/** Interactive frontend rollback: list this app+env's artifacts, lock the
 *  currently-live one (read back from the live index.html's `uct-version`
 *  metadata), let the operator pick an older one, then deploy it — rollback
 *  IS deploying an older artifact, so this calls the exact same
 *  deployFrontendFromArtifact the artifact-deploy flow uses. */
export async function rollbackFrontendInteractive(
  clients: AwsClients,
  env: EnvConfig,
  app: FrontendAppKey,
): Promise<void> {
  const rows = await listArtifacts(clients, app, env.key);
  if (rows.length === 0) {
    p.log.error(`No artifacts for ${app}/${env.key} — run build first.`);
    return;
  }
  const cfg = frontendApp(env, app);
  let liveVersion: string | null = null;
  if (cfg) {
    try {
      const { metadata } = await headObject(clients, cfg.bucket, 'index.html');
      liveVersion = metadata['uct-version'] ?? null;
    } catch {
      liveVersion = null; // no live index.html yet (fresh bucket) — nothing locked
    }
  }
  const liveKey = liveArtifactKey(rows, liveVersion);

  const picked = await runListPicker({
    title: `Rollback → ${app} (${env.label})`,
    rows: rollbackArtifactRows(rows, liveKey, Date.now()),
    mode: 'single',
  });
  const artifactKey = picked.confirmed ? picked.ids[0] : undefined;
  if (!artifactKey) {
    p.cancel('Rollback cancelled.');
    return;
  }
  const result = await deployFrontendFromArtifact(clients, env, { app, artifactKey }, { reporter: clackReporter() });
  if (result.ok) {
    p.log.success(`Rolled back ${app} to ${artifactKey} ✔`);
  } else {
    p.log.error(`Rollback failed at ${result.failedStage}: ${result.reason ?? 'unknown error'}`);
    process.exitCode = 1;
  }
}

/** Confirm (unless already gated by the picker), then roll + verify + audit. */
async function rollToTarget(
  clients: AwsClients,
  env: EnvConfig,
  live: string,
  target: string,
): Promise<void> {
  const go = await p.confirm({
    message: `Roll ${env.label} backend from ${shortArn(live)} → ${shortArn(target)}?`,
    initialValue: false,
  });
  if (p.isCancel(go) || !go) {
    p.cancel('Rollback cancelled.');
    return;
  }
  await rollAndVerify(clients, env, live, target);
}

/** The shared roll + wait + verify + audit (identical for both entry points). */
async function rollAndVerify(
  clients: AwsClients,
  env: EnvConfig,
  live: string,
  target: string,
): Promise<void> {
  const s = p.spinner();
  s.start(`Rolling back to ${shortArn(target)}`);
  let verified: boolean;
  try {
    await rollService(clients, env, target);
    await waitServiceStable(clients, env);
    verified = (await liveTaskDef(clients, env)) === target;
  } catch {
    verified = false;
  }
  recordAudit({
    env: env.key,
    action: 'rollback',
    ok: verified,
    preDeployLive: live,
    rolledBackTo: target,
    detail: verified ? 'revert verified' : 'revert did NOT verify',
  });
  if (verified) {
    s.stop(`Rolled back to ${shortArn(target)} ✔`);
  } else {
    // Don't print a green checkmark we couldn't verify (M5).
    s.stop(`Rollback to ${shortArn(target)} did NOT verify — check the service state now.`, 1);
    process.exitCode = 1;
  }
}

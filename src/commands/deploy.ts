/**
 * File: src/commands/deploy.ts
 * Purpose: The backend deploy sequence, end to end, with every safety gate the
 *   adversarial review demanded:
 *     1. Flyway migrate as a HARD GATE (register fresh migrate revision → run →
 *        exit 0 or abort — the image can't be run-task-overridden, so it's baked
 *        into a revision first).
 *     2. Register a new backend task-def revision at the built digest (preserving
 *        the infra-owned shape via the typed SDK — no jq field-stripping).
 *     3. Roll the service with the deployment circuit breaker (ALB /healthz
 *        auto-rollback).
 *     4. Detect a circuit-breaker rollback (live task-def != the one we deployed).
 *     5. Post-deploy smoke /healthz + /readyz — and on smoke FAILURE actively
 *        re-point the service to the previous revision (the breaker only reacts
 *        to /healthz, so a broken /readyz needs an explicit revert).
 * Consumers: the deploy wizard + the (future) CI wrapper.
 * Feature: UnitSync deploy control tower — deploy orchestration.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import {
  registerRevisionWithImage,
  runFlywayMigrate,
  rollService,
  waitServiceStable,
  liveTaskDef,
  pruneDeployTaskDefinitions,
  type ServiceWaitProgress,
} from '../aws/ecs.js';
import { smoke } from '../aws/health.js';
import { recentLogsSince, type LogLine } from '../aws/logs.js';
import { httpGlyph } from '../ui/theme.js';

export interface DeployInput {
  readonly runMigrate: boolean;
  /** Immutable digest refs (repo@sha256:…) built by the build step. */
  readonly backendImage: string;
  readonly migrateImage: string;
  /** Keep the newest N task-def revisions for each deploy family after success. */
  readonly pruneKeep?: number;
}

export interface DeployResult {
  readonly ok: boolean;
  readonly deployedTaskDef?: string;
  readonly rolledBackTo?: string;
  readonly failedStage?: string;
}

const DIGEST_REF = /@sha256:[0-9a-f]{64}$/;
const DEFAULT_PRUNE_KEEP = 20;

/**
 * Run the full backend deploy. Returns a structured result; the caller renders
 * it. Throws only on unexpected/unrecoverable AWS errors — an expected gate
 * failure (bad migration, failed smoke, breaker rollback) returns ok:false with
 * the stage. Every spinner is wrapped so a throw never leaves a live spinner,
 * and the pre-deploy live revision is captured up front so a smoke-failure
 * revert targets exactly what was serving (not a computed neighbour).
 */
export async function deployBackend(
  clients: AwsClients,
  env: EnvConfig,
  input: DeployInput,
): Promise<DeployResult> {
  // Validate the refs are immutable digests before mutating anything (M4).
  if (!DIGEST_REF.test(input.backendImage))
    throw new Error(`backendImage is not a digest ref (…@sha256:…): ${input.backendImage}`);
  if (input.runMigrate && !DIGEST_REF.test(input.migrateImage))
    throw new Error(`migrateImage is not a digest ref (…@sha256:…): ${input.migrateImage}`);

  // Capture the revision serving BEFORE we touch anything — the exact target to
  // revert to if the post-roll smoke fails (H2).
  const preDeployLive = await liveTaskDef(clients, env);
  let migrationApplied = false;

  // ── 1. Migration gate ──────────────────────────────────────────────────────
  if (input.runMigrate) {
    const migrated = await runMigrationGate(clients, env, input.migrateImage, 'rollout aborted');
    if (!migrated.ok) return migrated;
    migrationApplied = true;
  }

  // ── 2. Register the new backend revision ────────────────────────────────────
  const reg = p.spinner();
  reg.start('Registering backend task-definition revision');
  let newTaskDef: string;
  try {
    newTaskDef = await registerRevisionWithImage(
      clients,
      env.ecs.backendTaskFamily,
      env.ecs.backendContainer,
      input.backendImage,
    );
  } catch (e) {
    reg.stop(`Register failed: ${(e as Error).message}`, 1);
    if (migrationApplied) logForwardOnlyNotice(preDeployLive);
    throw e;
  }
  reg.stop(`Registered ${shortArn(newTaskDef)} ✔`);

  // ── 3. Roll the service (circuit breaker on) ────────────────────────────────
  const roll = p.spinner();
  roll.start('Rolling ECS service (circuit breaker: rollback on /healthz failure)');
  let stabilised = true;
  const rolloutReporter = createRolloutReporter(clients, env, newTaskDef, (message) =>
    roll.message(message),
  );
  try {
    await rollService(clients, env, newTaskDef);
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: newTaskDef,
      intervalMs: 15_000,
      onProgress: rolloutReporter,
    });
    if (progress.expectedDeploymentGone) stabilised = false;
  } catch {
    // update-service can throw (transient); services-stable can time out if the
    // breaker is slow-rolling. Either way the task-def comparison below is the
    // real arbiter — record that we didn't cleanly converge and stop the spinner
    // ONCE with a truthful message (M1: no double-stop, no false "converged").
    stabilised = false;
  }
  roll.stop(
    stabilised
      ? 'Rollout converged'
      : 'Target deployment left the service or did not converge — checking rollout state',
    stabilised ? 0 : 1,
  );

  // ── 4. Circuit-breaker rollback detection ───────────────────────────────────
  const live = await liveTaskDef(clients, env);
  if (live !== newTaskDef) {
    p.log.error(
      `The circuit breaker ROLLED BACK the deploy — the service settled on ${shortArn(live)}, ` +
        `not ${shortArn(newTaskDef)}. The new task failed its /healthz ALB check. ` +
        `Check backend CloudWatch logs.`,
    );
    if (migrationApplied) logForwardOnlyNotice(live);
    return {
      ok: false,
      failedStage: 'circuit-breaker-rollback',
      deployedTaskDef: newTaskDef,
      rolledBackTo: live,
    };
  }

  // ── 5. Post-deploy smoke — with active rollback on failure ──────────────────
  const sm = p.spinner();
  sm.start('Smoke test (/healthz + /readyz)');
  const probe = await smoke(env);
  sm.stop(probe.results.map((r) => `${r.path} ${httpGlyph(r.status)}`).join('   '));

  if (!probe.ok) {
    // The breaker only reacts to /healthz. A broken /readyz passes the ALB but
    // fails here — so we explicitly revert to the revision that was live BEFORE
    // this deploy (captured up front), not a computed neighbour.
    if (preDeployLive === newTaskDef) {
      p.log.error(
        'Smoke failed and there is no distinct prior revision to revert to — the bad revision is LIVE. Investigate now.',
      );
      if (migrationApplied) logForwardOnlyNotice(newTaskDef);
      return { ok: false, failedStage: 'smoke', deployedTaskDef: newTaskDef };
    }
    p.log.warn(`Smoke failed — reverting to the pre-deploy revision ${shortArn(preDeployLive)}.`);
    const rb = p.spinner();
    rb.start(`Rolling back to ${shortArn(preDeployLive)}`);
    let reverted: boolean;
    try {
      await rollService(clients, env, preDeployLive);
      await waitServiceStable(clients, env, { expectedTaskDefArn: preDeployLive });
      reverted = (await liveTaskDef(clients, env)) === preDeployLive;
    } catch {
      reverted = false;
    }
    if (reverted) {
      rb.stop(`Rolled back to ${shortArn(preDeployLive)} ✔`);
      if (migrationApplied) logForwardOnlyNotice(preDeployLive);
    } else {
      // M5: don't claim success we couldn't verify.
      rb.stop(`Rollback to ${shortArn(preDeployLive)} did NOT verify — check the service NOW.`, 1);
      if (migrationApplied) logForwardOnlyNotice(preDeployLive);
    }
    return { ok: false, failedStage: 'smoke', deployedTaskDef: newTaskDef, rolledBackTo: preDeployLive };
  }

  await pruneAfterSuccess(clients, env, input.pruneKeep ?? DEFAULT_PRUNE_KEEP);
  return { ok: true, deployedTaskDef: newTaskDef };
}

function logForwardOnlyNotice(appRevision: string): void {
  p.note(
    [
      `DB migration already succeeded; the app is on ${shortArn(appRevision)}.`,
      'The DB is forward-only and is NOT rolled back by UCT.',
      'The previous backend must remain schema-compatible with the migrated DB.',
      'If schema compatibility is broken, roll FORWARD with a fix. Do not attempt a DB rollback.',
    ].join('\n'),
    'Migration Safety',
  );
}

/** Run only the Flyway migration gate, without registering or rolling backend. */
export async function migrateOnly(
  clients: AwsClients,
  env: EnvConfig,
  migrateImage: string,
  pruneKeep = DEFAULT_PRUNE_KEEP,
): Promise<DeployResult> {
  if (!DIGEST_REF.test(migrateImage)) {
    throw new Error(`migrateImage is not a digest ref (…@sha256:…): ${migrateImage}`);
  }
  const result = await runMigrationGate(clients, env, migrateImage, 'no backend rollout attempted');
  if (result.ok) {
    await pruneAfterSuccess(clients, env, pruneKeep);
  }
  return result;
}

async function runMigrationGate(
  clients: AwsClients,
  env: EnvConfig,
  migrateImage: string,
  failureSuffix: string,
): Promise<DeployResult> {
  const s = p.spinner();
  s.start('Running Flyway migration (hard gate)');
  let result;
  try {
    result = await runFlywayMigrate(clients, env, migrateImage);
  } catch (e) {
    s.stop(`Migration errored: ${(e as Error).message}`, 1);
    return { ok: false, failedStage: 'migrate' };
  }
  if (!result.ok) {
    s.stop(
      `Migration FAILED (exit ${result.exitCode ?? 'none'}) — ${failureSuffix}. ` +
        `Check the flyway CloudWatch logs.${result.stoppedReason ? ` [${result.stoppedReason}]` : ''}`,
      1,
    );
    return { ok: false, failedStage: 'migrate' };
  }
  s.stop('Migration applied ✔');
  return { ok: true };
}

async function pruneAfterSuccess(
  clients: AwsClients,
  env: EnvConfig,
  keep: number,
): Promise<void> {
  try {
    const results = await pruneDeployTaskDefinitions(clients, env, keep);
    const total = results.reduce((sum, result) => sum + result.deregistered.length, 0);
    if (total > 0) {
      p.log.info(`Pruned ${total} stale task-definition revision(s); kept newest ${keep} per family.`);
    }
  } catch (e) {
    p.log.warn(`Deploy succeeded, but task-definition pruning failed: ${(e as Error).message}`);
  }
}

function createRolloutReporter(
  clients: AwsClients,
  env: EnvConfig,
  expectedTaskDefArn: string,
  updateSpinner: (message: string) => void,
): (progress: ServiceWaitProgress) => Promise<void> {
  const startedAt = Date.now();
  let lastCheckpointSecond = -60;
  let lastLogTimestamp = startedAt - 1;
  let lastEvent = '';

  return async (progress) => {
    const summary = formatRolloutProgress(progress, expectedTaskDefArn);
    updateSpinner(summary);

    const shouldCheckpoint =
      progress.elapsedSeconds === 0 ||
      progress.elapsedSeconds - lastCheckpointSecond >= 60 ||
      progress.stable ||
      progress.expectedDeploymentGone;
    if (!shouldCheckpoint) return;

    lastCheckpointSecond = progress.elapsedSeconds;
    const lines = [summary];
    if (progress.latestEvent && progress.latestEvent !== lastEvent) {
      lastEvent = progress.latestEvent;
      lines.push(`ecs: ${progress.latestEvent}`);
    }

    const newLogs = await recentLogsSince(clients, env, lastLogTimestamp + 1);
    const backendLines = newLogs.slice(-4).map(formatBackendLog);
    if (newLogs.length > 0) {
      lastLogTimestamp = Math.max(...newLogs.map((line) => line.timestamp));
    }
    if (backendLines.length > 0) {
      lines.push('backend logs:', ...backendLines.map((line) => `  ${line}`));
    }

    p.log.info(lines.join('\n'));
  };
}

export function formatRolloutProgress(
  progress: ServiceWaitProgress,
  expectedTaskDefArn: string,
): string {
  const deployments = progress.deployments
    .map(
      (d) =>
        `${shortArn(d.taskDef)} ${d.status}/${d.rolloutState} ${d.running}/${d.desired} run ${d.pending} pend`,
    )
    .join(' | ');
  const target = shortArn(expectedTaskDefArn);
  const state = progress.expectedDeploymentGone
    ? `target ${target} no longer active`
    : `target ${target}`;
  return (
    `Rollout +${progress.elapsedSeconds}s · service ${progress.running}/${progress.desired} running ` +
    `${progress.pending} pending · ${state} · ${deployments}`
  );
}

export function formatBackendLog(line: LogLine): string {
  const ts = new Date(line.timestamp).toISOString().replace('T', ' ').slice(11, 19);
  try {
    const parsed = JSON.parse(line.message) as Record<string, unknown>;
    const level = typeof parsed.level === 'number' ? levelName(parsed.level) : 'log';
    const release = typeof parsed.release === 'string' ? ` ${parsed.release}` : '';
    const service = typeof parsed.service === 'string' ? ` ${parsed.service}` : '';
    const msg =
      stringField(parsed, 'msg') ??
      stringField(parsed, 'event') ??
      stringField(parsed, 'message') ??
      line.message;
    const err = parsed.err;
    const errMessage =
      err && typeof err === 'object' && 'message' in err
        ? (err as { message?: unknown }).message
        : undefined;
    const suffix = typeof errMessage === 'string' ? ` (${errMessage})` : '';
    return truncate(`${ts} ${level}${release}${service}: ${msg}${suffix}`, 220);
  } catch {
    return truncate(`${ts} ${line.message}`, 220);
  }
}

function stringField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === 'string' ? value : undefined;
}

function levelName(level: number): string {
  if (level >= 60) return 'fatal';
  if (level >= 50) return 'error';
  if (level >= 40) return 'warn';
  if (level >= 30) return 'info';
  if (level >= 20) return 'debug';
  return 'trace';
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/** Trim a task-def ARN to `family:revision` for readable output. */
function shortArn(arn: string): string {
  const i = arn.lastIndexOf('/');
  return i >= 0 ? arn.slice(i + 1) : arn;
}

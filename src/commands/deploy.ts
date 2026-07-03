/**
 * File: src/commands/deploy.ts
 * Purpose: The backend deploy sequence, end to end, with every safety gate the
 *   adversarial review demanded:
 *     0. Refuse to start while another rollout is in flight (single-actor
 *        guard, UCT-11); the same snapshot supplies the pre-deploy revision.
 *     1. Flyway migrate as a HARD GATE (register fresh migrate revision → run →
 *        exit 0 or abort — the image can't be run-task-overridden, so it's baked
 *        into a revision first).
 *     2. Register a new backend task-def revision at the built digest (preserving
 *        the infra-owned shape via the typed SDK — no jq field-stripping).
 *     3. Roll the service with the deployment circuit breaker (ALB /healthz
 *        auto-rollback); an UpdateService failure is its own stage ('roll').
 *     4. Detect a circuit-breaker rollback (live task-def != the one we
 *        deployed); a failed verification read fails closed ('post-roll-verify'),
 *        and an unconverged rollout must verifiably SETTLE on the new revision
 *        or fail ('rollout-timeout') — never smoke-green a still-rolling service.
 *     5. Post-deploy smoke /healthz + /readyz — and on smoke FAILURE actively
 *        re-point the service to the previous revision (the breaker only reacts
 *        to /healthz, so a broken /readyz needs an explicit revert).
 *     6. Prune stale task-def revisions after success (never the live revision).
 *   The full failure-mode table lives in docs/deploy-sequence.md.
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
  rolloutSettledOn,
  liveTaskDef,
  assertNoRolloutInFlight,
  pruneDeployTaskDefinitions,
  type FlywayWaitOptions,
  type ServiceWaitProgress,
} from '../aws/ecs.js';
import { smoke } from '../aws/health.js';
import { recentLogsSince, type LogLine } from '../aws/logs.js';
import { httpGlyph } from '../ui/theme.js';
import { shortArn } from '../ui/format.js';

export interface DeployInput {
  readonly runMigrate: boolean;
  /** Immutable digest refs (repo@sha256:…) built by the build step. */
  readonly backendImage: string;
  readonly migrateImage: string;
  /** Keep the newest N task-def revisions for each deploy family after success. */
  readonly pruneKeep?: number;
}

/**
 * Closed vocabulary of failure stages. Adding a stage here MUST come with a
 * row in docs/deploy-sequence.md's failure table — the union exists so a new
 * stage is a visible, reviewable edit instead of a stray string.
 */
export type DeployFailedStage =
  | 'migrate'
  | 'roll'
  | 'circuit-breaker-rollback'
  | 'post-roll-verify'
  | 'rollout-timeout'
  | 'smoke';

export interface DeployResult {
  readonly ok: boolean;
  readonly deployedTaskDef?: string;
  readonly rolledBackTo?: string;
  readonly failedStage?: DeployFailedStage;
  /** The revision serving before this deploy touched anything (audit trail). */
  readonly preDeployLive?: string;
}

/**
 * Injection seam for the boundaries a unit test cannot reach (the live smoke
 * probe and the wall-clock wait cadence). Production callers omit it.
 */
export interface DeployDeps {
  readonly smokeFn?: typeof smoke;
  readonly rollWait?: { readonly intervalMs?: number; readonly maxWaitSeconds?: number };
  readonly flywayWait?: FlywayWaitOptions;
}

const DIGEST_REF = /@sha256:[0-9a-f]{64}$/;
/** Task-def revisions kept per family after a successful deploy/migrate. */
export const DEFAULT_PRUNE_KEEP = 20;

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
  deps: DeployDeps = {},
): Promise<DeployResult> {
  // Validate the refs are immutable digests before mutating anything (M4).
  if (!DIGEST_REF.test(input.backendImage))
    throw new Error(`backendImage is not a digest ref (…@sha256:…): ${input.backendImage}`);
  if (input.runMigrate && !DIGEST_REF.test(input.migrateImage))
    throw new Error(`migrateImage is not a digest ref (…@sha256:…): ${input.migrateImage}`);

  // Refuse to interleave with another rollout (UCT-11) — the breaker/arbiter
  // logic below assumes a single actor. The SAME snapshot supplies the
  // pre-deploy revision (the exact target to revert to if the post-roll smoke
  // fails, H2), so the clearance and the capture cannot disagree.
  const preDeployLive = await assertNoRolloutInFlight(clients, env);
  let migrationApplied = false;

  // ── 1. Migration gate ──────────────────────────────────────────────────────
  if (input.runMigrate) {
    const migrated = await runMigrationGate(
      clients,
      env,
      input.migrateImage,
      'rollout aborted',
      deps.flywayWait,
    );
    if (!migrated.ok) return { ...migrated, preDeployLive };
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
  // UpdateService failing is ITS OWN failure mode — the service was never
  // re-pointed, so falling through to the "did the breaker roll us back?"
  // arbiter would misdiagnose an IAM/validation error as a health rollback and
  // discard the real message.
  try {
    await rollService(clients, env, newTaskDef);
  } catch (e) {
    roll.stop(`UpdateService failed: ${(e as Error).message}`, 1);
    if (migrationApplied) logForwardOnlyNotice(preDeployLive);
    return { ok: false, failedStage: 'roll', deployedTaskDef: newTaskDef, preDeployLive };
  }

  let stabilised = true;
  const rolloutReporter = createRolloutReporter(clients, env, newTaskDef, (message) =>
    roll.message(message),
  );
  try {
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: newTaskDef,
      intervalMs: deps.rollWait?.intervalMs ?? 15_000,
      ...(deps.rollWait?.maxWaitSeconds !== undefined
        ? { maxWaitSeconds: deps.rollWait.maxWaitSeconds }
        : {}),
      onProgress: rolloutReporter,
    });
    if (progress.expectedDeploymentGone || !progress.stable) stabilised = false;
  } catch (e) {
    // The watcher can time out if the breaker is slow-rolling. Surface the
    // reason and let the settled-state checks below arbitrate truthfully.
    stabilised = false;
    roll.message(`Rollout watch ended: ${(e as Error).message}`);
  }
  roll.stop(
    stabilised
      ? 'Rollout converged'
      : 'Rollout did not cleanly converge — checking settled state',
    stabilised ? 0 : 1,
  );

  // ── 4. Circuit-breaker rollback detection ───────────────────────────────────
  // These verification reads run AFTER a migration may have been applied and
  // the service re-pointed — a transient read failure here must produce a
  // structured failure (and the forward-only notice), never an unhandled throw.
  let live: string;
  try {
    live = await liveTaskDef(clients, env);
  } catch (e) {
    p.log.error(
      `Could not verify the post-roll service state: ${(e as Error).message}. ` +
        `Check the service with 'uct status' NOW.`,
    );
    if (migrationApplied) logForwardOnlyNotice(newTaskDef, false);
    return { ok: false, failedStage: 'post-roll-verify', deployedTaskDef: newTaskDef, preDeployLive };
  }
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
      preDeployLive,
    };
  }

  // ── 4b. Rollout-timeout arbiter ─────────────────────────────────────────────
  // `liveTaskDef` reads the service's DESIRED task-def, which UpdateService
  // sets immediately — it says nothing about whether the new tasks are actually
  // serving. If the watcher did not see the rollout converge, require the
  // SETTLED state (single PRIMARY deployment on the new revision, counts
  // matched, rollout completed) before proceeding — otherwise the smoke probe
  // would hit old tasks still in the target group and a breaker rollback after
  // we exit would go unreported.
  if (!stabilised) {
    let settled: boolean;
    try {
      settled = await rolloutSettledOn(clients, env, newTaskDef);
    } catch (e) {
      p.log.error(`Could not verify the rollout settled: ${(e as Error).message}.`);
      settled = false; // fail closed — never smoke-green an unverified rollout
    }
    if (!settled) {
      p.log.error(
        `Rollout of ${shortArn(newTaskDef)} did not converge within the watch window. ` +
          `The service still has unsettled deployments — NOT declaring success. ` +
          `Watch it with 'uct status'; the circuit breaker may still roll back.`,
      );
      if (migrationApplied) logForwardOnlyNotice(newTaskDef, false);
      return { ok: false, failedStage: 'rollout-timeout', deployedTaskDef: newTaskDef, preDeployLive };
    }
  }

  // ── 5. Post-deploy smoke — with active rollback on failure ──────────────────
  const smokeFn = deps.smokeFn ?? smoke;
  const sm = p.spinner();
  sm.start('Smoke test (/healthz + /readyz)');
  const probe = await smokeFn(env);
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
      return { ok: false, failedStage: 'smoke', deployedTaskDef: newTaskDef, preDeployLive };
    }
    p.log.warn(`Smoke failed — reverting to the pre-deploy revision ${shortArn(preDeployLive)}.`);
    const rb = p.spinner();
    rb.start(`Rolling back to ${shortArn(preDeployLive)}`);
    let reverted: boolean;
    try {
      await rollService(clients, env, preDeployLive);
      await waitServiceStable(clients, env, {
        expectedTaskDefArn: preDeployLive,
        ...(deps.rollWait ?? {}),
      });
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
      if (migrationApplied) logForwardOnlyNotice(preDeployLive, false);
    }
    return { ok: false, failedStage: 'smoke', deployedTaskDef: newTaskDef, rolledBackTo: preDeployLive, preDeployLive };
  }

  await pruneAfterSuccess(clients, env, input.pruneKeep ?? DEFAULT_PRUNE_KEEP);
  return { ok: true, deployedTaskDef: newTaskDef, preDeployLive };
}

function logForwardOnlyNotice(appRevision: string, revisionVerified = true): void {
  p.note(
    [
      revisionVerified
        ? `DB migration already succeeded; the app is on ${shortArn(appRevision)}.`
        : `DB migration already succeeded; the service was last pointed at ` +
          `${shortArn(appRevision)}, but its live state could NOT be verified — ` +
          `check 'uct status' NOW.`,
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
  deps: DeployDeps = {},
): Promise<DeployResult> {
  if (!DIGEST_REF.test(migrateImage)) {
    throw new Error(`migrateImage is not a digest ref (…@sha256:…): ${migrateImage}`);
  }
  const result = await runMigrationGate(
    clients,
    env,
    migrateImage,
    'no backend rollout attempted',
    deps.flywayWait,
  );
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
  flywayWait?: FlywayWaitOptions,
): Promise<DeployResult> {
  const s = p.spinner();
  s.start('Running Flyway migration (hard gate)');
  let result;
  try {
    result = await runFlywayMigrate(clients, env, migrateImage, flywayWait ?? {});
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

    // Log lines are checkpoint garnish — a throttled/failed CloudWatch read
    // must never abort the rollout watch (the waiter treats onProgress errors
    // as cosmetic too, but don't rely on that alone).
    try {
      const newLogs = await recentLogsSince(clients, env, lastLogTimestamp + 1);
      const backendLines = newLogs.slice(-4).map(formatBackendLog);
      if (newLogs.length > 0) {
        lastLogTimestamp = Math.max(...newLogs.map((line) => line.timestamp));
      }
      if (backendLines.length > 0) {
        lines.push('backend logs:', ...backendLines.map((line) => `  ${line}`));
      }
    } catch {
      lines.push('backend logs: (unavailable this checkpoint)');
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

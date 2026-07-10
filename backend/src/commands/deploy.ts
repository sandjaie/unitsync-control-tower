/**
 * File: backend/src/commands/deploy.ts
 * Purpose: The backend deploy sequence, end to end, with every safety gate the
 *   adversarial review demanded: single-actor in-flight guard (UCT-11) →
 *   UCT-owned backend task rendering + secret-reference preflight → Flyway
 *   migrate as a HARD GATE (fresh owned revision at the new digest; exit 0 or
 *   abort) → typed task-def registration → circuit-breaker roll ('roll' is its
 *   own failure stage) → breaker-rollback detection with fail-closed
 *   verification ('post-roll-verify') and a settled-state arbiter
 *   ('rollout-timeout' — never smoke-green a still-rolling service) → smoke
 *   with active revert to the CAPTURED pre-deploy revision → post-success
 *   prune (never the live revision). Canonical failure-mode table:
 *   docs/deploy-sequence.md.
 * Consumers: backend/src/audit.ts, backend/src/commands/deploy-orchestration.ts, backend/src/control-tower.ts, cli/src/commands/deploy-orchestration.ts, cli/src/index.ts, cli/src/ui/deploy-view/run.ts, cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — deploy orchestration.
 */

import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import {
  backendTaskDefinition,
  registerTaskDefinition,
  validateTaskDefinitionSecrets,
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
import { httpStatusText, shortArn } from '../format.js';
import { silentReporter, type DeployReporter } from '../reporter.js';

export interface DeployInput {
  readonly runMigrate: boolean;
  /** Immutable digest refs (repo@sha256:…) built by the build step. */
  readonly backendImage: string;
  readonly migrateImage: string;
  /** Exact selected-image revision already registered by Flyway info. */
  readonly flywayTaskDefinitionArn?: string;
  /** Keep the newest N task-def revisions for each deploy family after success. */
  readonly pruneKeep?: number;
}

/**
 * Closed vocabulary of failure stages. Adding a stage here MUST come with a
 * row in docs/deploy-sequence.md's failure table — the union exists so a new
 * stage is a visible, reviewable edit instead of a stray string.
 */
export type DeployFailedStage =
  | 'migration-safety'
  | 'secret-preflight'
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
  readonly flywayTaskDefinitionArn?: string;
  readonly reporter?: DeployReporter;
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
  const reporter = deps.reporter ?? silentReporter();
  const preDeployLive = await assertNoRolloutInFlight(clients, env);
  let migrationApplied = false;

  const backendDefinition = backendTaskDefinition(env, input.backendImage);
  reporter.stageStart('secret-preflight', 'Validating task-definition secret references');
  try {
    await validateTaskDefinitionSecrets(clients, backendDefinition);
  } catch (error) {
    reporter.stageFailed('secret-preflight', (error as Error).message);
    return { ok: false, failedStage: 'secret-preflight', preDeployLive };
  }
  reporter.stageDone('secret-preflight', 'Task-definition secret references are reachable ✔');

  // ── 1. Migration gate ──────────────────────────────────────────────────────
  if (input.runMigrate) {
    const migrated = await runMigrationGate(
      clients,
      env,
      input.migrateImage,
      'rollout aborted',
      reporter,
      deps.flywayWait,
      input.flywayTaskDefinitionArn,
    );
    if (!migrated.ok) return { ...migrated, preDeployLive };
    migrationApplied = true;
  }

  // ── 2. Register the new backend revision ────────────────────────────────────
  reporter.stageStart('register', 'Registering backend task-definition revision');
  let newTaskDef: string;
  try {
    newTaskDef = await registerTaskDefinition(clients, backendDefinition);
  } catch (e) {
    reporter.stageFailed('register', `Register failed: ${(e as Error).message}`);
    if (migrationApplied) logForwardOnlyNotice(reporter, preDeployLive);
    throw e;
  }
  reporter.stageDone('register', `Registered ${shortArn(newTaskDef)} ✔`);

  // ── 3. Roll the service (circuit breaker on) ────────────────────────────────
  reporter.stageStart('roll', 'Rolling ECS service (circuit breaker: rollback on /healthz failure)');
  // UpdateService failing is ITS OWN failure mode — the service was never
  // re-pointed, so falling through to the "did the breaker roll us back?"
  // arbiter would misdiagnose an IAM/validation error as a health rollback and
  // discard the real message.
  try {
    await rollService(clients, env, newTaskDef);
  } catch (e) {
    reporter.stageFailed('roll', `UpdateService failed: ${(e as Error).message}`);
    if (migrationApplied) logForwardOnlyNotice(reporter, preDeployLive);
    return { ok: false, failedStage: 'roll', deployedTaskDef: newTaskDef, preDeployLive };
  }

  let stabilised = true;
  const rolloutReporter = createRolloutReporter(clients, env, newTaskDef, reporter);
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
    reporter.stageProgress('roll', `Rollout watch ended: ${(e as Error).message}`);
  }
  if (stabilised) {
    reporter.stageDone('roll', 'Rollout converged');
  } else {
    // Close out the roll stage before the verify stage starts. This matches
    // develop, which called roll.stop(...) exactly once on BOTH branches; the
    // settled-state arbiter below runs on the verify stage. Not closing it
    // left the clackReporter roll spinner live while verify started a second
    // one (two concurrent spinners corrupting the terminal), and left the Ink
    // roll row stuck 'active' after a successful slow converge.
    reporter.stageDone('roll', 'Rollout did not cleanly converge — checking settled state');
  }

  // ── 4. Circuit-breaker rollback detection ───────────────────────────────────
  // These verification reads run AFTER a migration may have been applied and
  // the service re-pointed — a transient read failure here must produce a
  // structured failure (and the forward-only notice), never an unhandled throw.
  reporter.stageStart('verify', 'Verifying rollout settled');
  let live: string;
  try {
    live = await liveTaskDef(clients, env);
  } catch (e) {
    reporter.stageFailed(
      'verify',
      `Could not verify the post-roll service state: ${(e as Error).message}. ` +
        `Check the service with 'uct status' NOW.`,
    );
    if (migrationApplied) logForwardOnlyNotice(reporter, newTaskDef, false);
    return { ok: false, failedStage: 'post-roll-verify', deployedTaskDef: newTaskDef, preDeployLive };
  }
  if (live !== newTaskDef) {
    reporter.stageFailed(
      'verify',
      `The circuit breaker ROLLED BACK the deploy — the service settled on ${shortArn(live)}, ` +
        `not ${shortArn(newTaskDef)}. The new task failed its /healthz ALB check. ` +
        `Check backend CloudWatch logs.`,
    );
    if (migrationApplied) logForwardOnlyNotice(reporter, live);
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
      settled = false; // fail closed — never smoke-green an unverified rollout
      reporter.stageFailed('verify', `Could not verify the rollout settled: ${(e as Error).message}.`);
    }
    if (!settled) {
      reporter.stageFailed(
        'verify',
        `Rollout of ${shortArn(newTaskDef)} did not converge within the watch window. ` +
          `The service still has unsettled deployments — NOT declaring success. ` +
          `Watch it with 'uct status'; the circuit breaker may still roll back.`,
      );
      if (migrationApplied) logForwardOnlyNotice(reporter, newTaskDef, false);
      return { ok: false, failedStage: 'rollout-timeout', deployedTaskDef: newTaskDef, preDeployLive };
    }
  }
  reporter.stageDone('verify', `Settled on ${shortArn(newTaskDef)}`);

  // ── 5. Post-deploy smoke — with active rollback on failure ──────────────────
  const smokeFn = deps.smokeFn ?? smoke;
  reporter.stageStart('smoke', 'Smoke test (/healthz + /readyz)');
  const probe = await smokeFn(env);
  const probeSummary = probe.results.map((r) => `${r.path} ${httpStatusText(r)}`).join('   ');
  reporter.stageProgress('smoke', probeSummary);

  if (!probe.ok) {
    // The breaker only reacts to /healthz. A broken /readyz passes the ALB but
    // fails here — so we explicitly revert to the revision that was live BEFORE
    // this deploy (captured up front), not a computed neighbour.
    if (preDeployLive === newTaskDef) {
      reporter.stageFailed(
        'smoke',
        'Smoke failed and there is no distinct prior revision to revert to — the bad revision is LIVE. Investigate now.',
      );
      if (migrationApplied) logForwardOnlyNotice(reporter, newTaskDef);
      return { ok: false, failedStage: 'smoke', deployedTaskDef: newTaskDef, preDeployLive };
    }
    reporter.stageFailed('smoke', `Smoke failed — reverting to the pre-deploy revision ${shortArn(preDeployLive)}.`);
    reporter.stageProgress('smoke', `Rolling back to ${shortArn(preDeployLive)}`);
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
      reporter.stageDone('smoke', `Rolled back to ${shortArn(preDeployLive)} ✔`);
      if (migrationApplied) logForwardOnlyNotice(reporter, preDeployLive);
    } else {
      // M5: don't claim success we couldn't verify.
      reporter.stageFailed('smoke', `Rollback to ${shortArn(preDeployLive)} did NOT verify — check the service NOW.`);
      if (migrationApplied) logForwardOnlyNotice(reporter, preDeployLive, false);
    }
    return {
      ok: false,
      failedStage: 'smoke',
      deployedTaskDef: newTaskDef,
      ...(reverted ? { rolledBackTo: preDeployLive } : {}),
      preDeployLive,
    };
  }

  reporter.stageDone('smoke', probeSummary);
  await pruneAfterSuccess(clients, env, reporter, input.pruneKeep ?? DEFAULT_PRUNE_KEEP);
  return { ok: true, deployedTaskDef: newTaskDef, preDeployLive };
}

function logForwardOnlyNotice(
  reporter: DeployReporter,
  appRevision: string,
  revisionVerified = true,
): void {
  reporter.note('migration-safety', [
    revisionVerified
      ? `DB migration already succeeded; the app is on ${shortArn(appRevision)}.`
      : `DB migration already succeeded; the service was last pointed at ` +
        `${shortArn(appRevision)}, but its live state could NOT be verified — ` +
        `check 'uct status' NOW.`,
    'The DB is forward-only and is NOT rolled back by UCT.',
    'The previous backend must remain schema-compatible with the migrated DB.',
    'If schema compatibility is broken, roll FORWARD with a fix. Do not attempt a DB rollback.',
  ]);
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
  const reporter = deps.reporter ?? silentReporter();
  const result = await runMigrationGate(
    clients,
    env,
    migrateImage,
    'no backend rollout attempted',
    reporter,
    deps.flywayWait,
    deps.flywayTaskDefinitionArn,
  );
  if (result.ok) {
    await pruneAfterSuccess(clients, env, reporter, pruneKeep);
  }
  return result;
}

async function runMigrationGate(
  clients: AwsClients,
  env: EnvConfig,
  migrateImage: string,
  failureSuffix: string,
  reporter: DeployReporter,
  flywayWait?: FlywayWaitOptions,
  flywayTaskDefinitionArn?: string,
): Promise<DeployResult> {
  reporter.stageStart('migrate', 'Running Flyway migration (hard gate)');
  let result;
  try {
    result = await runFlywayMigrate(clients, env, migrateImage, {
      ...(flywayWait ?? {}),
      ...(flywayTaskDefinitionArn ? { taskDefinitionArn: flywayTaskDefinitionArn } : {}),
    });
  } catch (e) {
    reporter.stageFailed('migrate', `Migration errored: ${(e as Error).message}`);
    return { ok: false, failedStage: 'migrate' };
  }
  if (!result.ok) {
    reporter.stageFailed(
      'migrate',
      `Migration FAILED (exit ${result.exitCode ?? 'none'}) — ${failureSuffix}. ` +
        `Check the flyway CloudWatch logs.${result.stoppedReason ? ` [${result.stoppedReason}]` : ''}`,
    );
    return { ok: false, failedStage: 'migrate' };
  }
  reporter.stageDone('migrate', 'Migration applied ✔');
  return { ok: true };
}

async function pruneAfterSuccess(
  clients: AwsClients,
  env: EnvConfig,
  reporter: DeployReporter,
  keep: number,
): Promise<void> {
  try {
    reporter.stageStart('prune', 'Pruning stale task-definition revisions');
    const results = await pruneDeployTaskDefinitions(clients, env, keep);
    const total = results.reduce((sum, result) => sum + result.deregistered.length, 0);
    // Command-mode parity (byte-for-byte with develop): the prune summary is a
    // single p.log.info line ONLY when something was actually pruned, and
    // NOTHING when total === 0. We signal that "nothing to say" case with an
    // EMPTY summary; clackReporter stays silent on it, while the Ink reducer
    // still records prune as done (its terminal-success marker). See
    // clackReporter's prune handling in ui/deploy-view/reporter.ts.
    reporter.stageDone(
      'prune',
      total > 0
        ? `Pruned ${total} stale task-definition revision(s); kept newest ${keep} per family.`
        : '',
    );
  } catch (e) {
    // Prune failure is NON-FATAL — the deploy already succeeded. Surface the
    // warning AND still mark prune done so the live view reaches its terminal
    // success state (the reducer keys success on prune-done); otherwise the
    // panel would sit amber forever while the result/audit say success
    // (Codex review). clackReporter emits the warn via p.log.warn, unchanged
    // from develop; the Ink view now renders warn notes too.
    reporter.note('warn', [
      `Deploy succeeded, but task-definition pruning failed: ${(e as Error).message}`,
    ]);
    reporter.stageDone('prune', '');
  }
}

function createRolloutReporter(
  clients: AwsClients,
  env: EnvConfig,
  expectedTaskDefArn: string,
  reporter: DeployReporter,
): (progress: ServiceWaitProgress) => Promise<void> {
  const startedAt = Date.now();
  let lastCheckpointSecond = -60;
  let lastLogTimestamp = startedAt - 1;
  let lastEvent = '';

  return async (progress) => {
    const summary = formatRolloutProgress(progress, expectedTaskDefArn);
    reporter.stageProgress('roll', summary);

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

    reporter.stageDetail('roll', lines);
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

/**
 * File: backend/src/commands/deploy-stages.ts
 * Purpose: Stage helpers for backend deployment: secret preflight, backend
 *   revision registration, ECS rollout/verification, smoke rollback, migration
 *   gate, and post-success pruning.
 * Consumers: backend/src/commands/deploy.ts
 * Feature: UnitSync deploy control tower — deploy orchestration.
 */

import {
  liveTaskDef,
  pruneDeployTaskDefinitions,
  registerTaskDefinition,
  rollService,
  rolloutSettledOn,
  runFlywayMigrate,
  validateTaskDefinitionSecrets,
  waitServiceStable,
} from '../aws/ecs.js';
import type {
  backendTaskDefinition,
  FlywayWaitOptions,
  ServiceWaitProgress,
} from '../aws/ecs.js';
import type { AwsClients } from '../aws/clients.js';
import { smoke } from '../aws/health.js';
import { recentLogsSince, type LogLine } from '../aws/logs.js';
import type { EnvConfig } from '../config/environments.js';
import { httpStatusText, shortArn } from '../format.js';
import type { DeployReporter } from '../reporter.js';
import type { DeployDeps, DeployResult } from './deploy.js';

type BackendTaskDefinition = ReturnType<typeof backendTaskDefinition>;

export async function runSecretPreflightStage(
  clients: AwsClients,
  backendDefinition: BackendTaskDefinition,
  reporter: DeployReporter,
  preDeployLive: string,
): Promise<DeployResult | null> {
  reporter.stageStart('secret-preflight', 'Validating task-definition secret references');
  try {
    await validateTaskDefinitionSecrets(clients, backendDefinition);
  } catch (error) {
    reporter.stageFailed('secret-preflight', (error as Error).message);
    return { ok: false, failedStage: 'secret-preflight', preDeployLive };
  }
  reporter.stageDone('secret-preflight', 'Task-definition secret references are reachable ✔');
  return null;
}

export async function registerBackendRevisionStage(
  clients: AwsClients,
  backendDefinition: BackendTaskDefinition,
  reporter: DeployReporter,
  migrationApplied: boolean,
  preDeployLive: string,
): Promise<string> {
  reporter.stageStart('register', 'Registering backend task-definition revision');
  try {
    const newTaskDef = await registerTaskDefinition(clients, backendDefinition);
    reporter.stageDone('register', `Registered ${shortArn(newTaskDef)} ✔`);
    return newTaskDef;
  } catch (e) {
    reporter.stageFailed('register', `Register failed: ${(e as Error).message}`);
    if (migrationApplied) logForwardOnlyNotice(reporter, preDeployLive);
    throw e;
  }
}

export interface RollServiceAndWatchStageResult {
  readonly result?: DeployResult;
  readonly stabilised: boolean;
}

export async function rollServiceAndWatchStage(
  clients: AwsClients,
  env: EnvConfig,
  newTaskDef: string,
  reporter: DeployReporter,
  migrationApplied: boolean,
  preDeployLive: string,
  deps: Pick<DeployDeps, 'rollWait'>,
): Promise<RollServiceAndWatchStageResult> {
  reporter.stageStart('roll', 'Rolling ECS service (circuit breaker: rollback on /healthz failure)');
  // UpdateService failing is ITS OWN failure mode — the service was never
  // re-pointed, so falling through to the breaker arbiter would misdiagnose an
  // IAM/validation error as a health rollback and discard the real message.
  try {
    await rollService(clients, env, newTaskDef);
  } catch (e) {
    reporter.stageFailed('roll', `UpdateService failed: ${(e as Error).message}`);
    if (migrationApplied) logForwardOnlyNotice(reporter, preDeployLive);
    return {
      result: { ok: false, failedStage: 'roll', deployedTaskDef: newTaskDef, preDeployLive },
      stabilised: false,
    };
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
    // develop, which called roll.stop(...) exactly once on BOTH branches.
    reporter.stageDone('roll', 'Rollout did not cleanly converge — checking settled state');
  }
  return { stabilised };
}

export async function verifyRolloutSettledStage(
  clients: AwsClients,
  env: EnvConfig,
  newTaskDef: string,
  reporter: DeployReporter,
  migrationApplied: boolean,
  preDeployLive: string,
  stabilised: boolean,
): Promise<DeployResult | null> {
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

  // `liveTaskDef` reads the service's DESIRED task-def, which UpdateService
  // sets immediately — it says nothing about whether the new tasks are actually
  // serving. If the watcher did not converge, require SETTLED service state.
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
  return null;
}

export async function runSmokeWithRollbackStage(
  clients: AwsClients,
  env: EnvConfig,
  newTaskDef: string,
  reporter: DeployReporter,
  migrationApplied: boolean,
  preDeployLive: string,
  deps: Pick<DeployDeps, 'rollWait' | 'smokeFn'>,
): Promise<DeployResult> {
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
    const reverted = await revertToPreDeployRevision(clients, env, preDeployLive, deps);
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
  return { ok: true, deployedTaskDef: newTaskDef, preDeployLive };
}

/** Run only the Flyway migration gate, without registering or rolling backend. */
export async function runMigrationGate(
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

export async function pruneAfterSuccess(
  clients: AwsClients,
  env: EnvConfig,
  reporter: DeployReporter,
  keep: number,
): Promise<void> {
  try {
    reporter.stageStart('prune', 'Pruning stale task-definition revisions');
    const results = await pruneDeployTaskDefinitions(clients, env, keep);
    const total = results.reduce((sum, result) => sum + result.deregistered.length, 0);
    // Command-mode parity: the prune summary is a single p.log.info line ONLY
    // when something was actually pruned, and NOTHING when total === 0.
    reporter.stageDone(
      'prune',
      total > 0
        ? `Pruned ${total} stale task-definition revision(s); kept newest ${keep} per family.`
        : '',
    );
  } catch (e) {
    // Prune failure is NON-FATAL — the deploy already succeeded.
    reporter.note('warn', [
      `Deploy succeeded, but task-definition pruning failed: ${(e as Error).message}`,
    ]);
    reporter.stageDone('prune', '');
  }
}

async function revertToPreDeployRevision(
  clients: AwsClients,
  env: EnvConfig,
  preDeployLive: string,
  deps: Pick<DeployDeps, 'rollWait'>,
): Promise<boolean> {
  try {
    await rollService(clients, env, preDeployLive);
    await waitServiceStable(clients, env, {
      expectedTaskDefArn: preDeployLive,
      ...(deps.rollWait ?? {}),
    });
    return (await liveTaskDef(clients, env)) === preDeployLive;
  } catch {
    return false;
  }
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
    // must never abort the rollout watch.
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

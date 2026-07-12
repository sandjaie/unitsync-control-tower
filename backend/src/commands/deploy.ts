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
 * Consumers: backend/src/audit.ts, backend/src/commands/deploy-orchestration.ts, backend/src/commands/deploy-stages.ts, backend/src/control-tower.ts, cli/src/commands/deploy-orchestration.ts, cli/src/commands/run-action-handlers.ts, cli/src/ui/deploy-view/run.ts, cli/src/ui/shell/dispatch-resolved-action.ts, cli/src/ui/shell/run-deploy-or-migrate.ts
 * Feature: UnitSync deploy control tower — deploy orchestration.
 */

import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import {
  backendTaskDefinition,
  assertNoRolloutInFlight,
  type FlywayWaitOptions,
} from '../aws/ecs.js';
import type { smoke } from '../aws/health.js';
import { silentReporter, type DeployReporter } from '../reporter.js';
import {
  pruneAfterSuccess,
  registerBackendRevisionStage,
  rollServiceAndWatchStage,
  runMigrationGate,
  runSecretPreflightStage,
  runSmokeWithRollbackStage,
  verifyRolloutSettledStage,
} from './deploy-stages.js';

export { formatBackendLog, formatRolloutProgress } from './deploy-stages.js';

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
  const secretPreflight = await runSecretPreflightStage(clients, backendDefinition, reporter, preDeployLive);
  if (secretPreflight) return secretPreflight;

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
  const newTaskDef = await registerBackendRevisionStage(
    clients,
    backendDefinition,
    reporter,
    migrationApplied,
    preDeployLive,
  );

  // ── 3. Roll the service (circuit breaker on) ────────────────────────────────
  const rolled = await rollServiceAndWatchStage(
    clients,
    env,
    newTaskDef,
    reporter,
    migrationApplied,
    preDeployLive,
    deps,
  );
  if (rolled.result) return rolled.result;

  // ── 4. Circuit-breaker rollback detection ───────────────────────────────────
  // ── 4b. Rollout-timeout arbiter ─────────────────────────────────────────────
  const verify = await verifyRolloutSettledStage(
    clients,
    env,
    newTaskDef,
    reporter,
    migrationApplied,
    preDeployLive,
    rolled.stabilised,
  );
  if (verify) return verify;

  // ── 5. Post-deploy smoke — with active rollback on failure ──────────────────
  const smokeResult = await runSmokeWithRollbackStage(
    clients,
    env,
    newTaskDef,
    reporter,
    migrationApplied,
    preDeployLive,
    deps,
  );
  if (!smokeResult.ok) return smokeResult;

  await pruneAfterSuccess(clients, env, reporter, input.pruneKeep ?? DEFAULT_PRUNE_KEEP);
  return smokeResult;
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


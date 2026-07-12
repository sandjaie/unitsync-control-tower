/**
 * File: cli/src/commands/run-action-handlers.ts
 * Purpose: CLI action handlers used by the `uct` entrypoint. Keeps terminal
 *   command dispatch behavior outside the top-level process/account wiring.
 * Consumers: cli/src/index.ts
 * Feature: UnitSync deploy control tower — CLI command dispatch.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import { buildTargetsForSelection, frontendDeployBlockedReason } from '../../../backend/src/commands/build.js';
import { DEFAULT_PRUNE_KEEP } from '../../../backend/src/commands/deploy.js';
import type { EnvConfig, FrontendAppKey } from '../../../backend/src/config/environments.js';
import { repoRoot } from '../../../backend/src/build/docker.js';
import {
  ensureManagedClone,
  latestReleaseTag,
  listRefs,
  managedClonePath,
  materializeSourceRef,
  resolveSourceRef,
  type SourceRef,
  type SourceRefRequest,
} from '../../../backend/src/build/source-ref.js';
import type { ParsedArgs } from '../cli/args.js';
import {
  buildDryRun,
  deployDryRun,
  pruneDryRun,
  rollbackDryRun,
} from './dry-run.js';
import {
  deployFrontendsIfSafe,
  makeRunDeploy,
  renderDeployResult,
} from './deploy-orchestration.js';
import { runDoctor } from './doctor.js';
import { showLogs } from './logs.js';
import { pruneTaskDefinitions, pruneTaskDefinitionsInteractive } from './prune.js';
import { rollbackBackend, rollbackBackendInteractive } from './rollback.js';
import { showStatus } from './status.js';
import { clackReporter } from '../ui/deploy-view/reporter.js';
import { runDeployView } from '../ui/deploy-view/run.js';
import { runDashboard } from '../ui/dashboard/Dashboard.js';
import { confirmDeploy, pickBuildTargets, pickDeployPlan, pickSourceRef } from '../ui/wizard.js';

export interface RunActionContext {
  readonly commandMode: boolean;
  readonly opts: ParsedArgs;
  readonly statusDeps?: Parameters<typeof showStatus>[3];
}

export interface DeployPlan {
  readonly deployBackend: boolean;
  readonly runMigrate: boolean;
  readonly frontends: FrontendAppKey[];
}

export function isInteractiveCliSession(ctx: Pick<RunActionContext, 'commandMode' | 'opts'>): boolean {
  return !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
}

export async function handleStatusAction(
  clients: AwsClients,
  env: EnvConfig,
  ctx: RunActionContext,
): Promise<void> {
  // Command mode keeps the one-shot/JSON contract; the interactive menu opens
  // the live dashboard (Esc/q returns here).
  if (ctx.commandMode) await showStatus(clients, env, ctx.opts.json, ctx.statusDeps ?? {});
  else await runDashboard(clients, env);
}

export async function handleLogsAction(
  clients: AwsClients,
  env: EnvConfig,
  ctx: RunActionContext,
): Promise<void> {
  await showLogs(clients, env, ctx.opts.sinceMinutes ?? 10);
}

export async function handleDoctorAction(
  clients: AwsClients,
  env: EnvConfig,
  ctx: RunActionContext,
): Promise<void> {
  await runDoctor(clients, env, ctx.opts.json);
}

export async function handleRollbackAction(
  clients: AwsClients,
  env: EnvConfig,
  ctx: RunActionContext,
): Promise<void> {
  if (ctx.opts.dryRun) {
    await rollbackDryRun(clients, env);
    return;
  }
  if (isInteractiveCliSession(ctx)) await rollbackBackendInteractive(clients, env);
  else await rollbackBackend(clients, env, assumeYes(ctx));
}

export async function handlePruneAction(
  clients: AwsClients,
  env: EnvConfig,
  ctx: RunActionContext,
): Promise<void> {
  const pruneKeep = ctx.opts.keep ?? DEFAULT_PRUNE_KEEP;
  if (ctx.opts.dryRun) {
    await pruneDryRun(clients, env, pruneKeep);
    return;
  }
  if (isInteractiveCliSession(ctx)) await pruneTaskDefinitionsInteractive(clients, env, pruneKeep);
  else await pruneTaskDefinitions(clients, env, pruneKeep, assumeYes(ctx));
}

export async function handleBuildAction(
  clients: AwsClients,
  env: EnvConfig,
  repo: string | undefined,
  ctx: RunActionContext,
): Promise<void> {
  const sourceRef = await resolveActionSourceRef(ctx, repo);
  const targets = ctx.opts.targets ?? (ctx.opts.ci ? ['backend', 'flyway'] : await pickBuildTargets());
  if (ctx.opts.dryRun) {
    // A build IS a push to shared ECR — silent ignore of --dry-run here would
    // be a real cloud mutation under a mutate-nothing flag.
    await buildDryRun(env, sourceRef, targets);
    return;
  }
  if (targets.length === 0) {
    p.log.info('No build targets selected.');
    return;
  }
  // Pass clackReporter (not the silent default): its stageLog writes each
  // docker/npm line to stdout, so `uct build` still shows build output.
  const built = await buildTargetsForSelection(clients, env, targets, sourceRef, env.key, clackReporter());
  if (built.images.length > 0) {
    p.log.success(
      `Built + pushed: ${built.images.map((b) => `${b.target}@${b.digest.slice(0, 15)}…`).join(', ')}`,
    );
  }
  if (built.frontends.length > 0) {
    p.log.success(
      `Built local frontend artifact(s): ${built.frontends
        .map((b) => `${b.target} → ${b.outputDir}`)
        .join(', ')}`,
    );
    if (!env.frontends.deployEnabled) p.log.info(frontendDeployBlockedReason(env));
  }
}

export async function handleMigrateOrDeployAction(
  action: 'migrate' | 'deploy',
  clients: AwsClients,
  env: EnvConfig,
  repo: string | undefined,
  ctx: RunActionContext,
): Promise<void> {
  const sourceRef = await resolveActionSourceRef(ctx, repo);
  const plan =
    action === 'migrate'
      ? { deployBackend: false, runMigrate: true, frontends: [] }
      : await resolveDeployPlan(ctx);
  if (!plan.deployBackend && !plan.runMigrate && plan.frontends.length === 0) {
    p.log.info('Nothing selected to deploy.');
    return;
  }
  if (ctx.opts.dryRun) {
    // Read-only preview; a real run's build already pushes, so a dry run must
    // stop before building. No confirm gate — nothing will mutate.
    await deployDryRun(clients, env, sourceRef, plan, {
      allowContractMigrations: ctx.opts.allowContractMigrations,
    });
    return;
  }
  if (!assumeYes(ctx) && !(await confirmDeploy(env, plan, await materializeSourceRef(sourceRef)))) {
    p.cancel('Deploy cancelled.');
    return;
  }

  const backendOk = await runBackendIfSelected(clients, env, plan, sourceRef, ctx);

  // Frontends share the one resolved sourceRef. The Ink deploy view (if any) is
  // scoped to runDeploy above and has unmounted by now, so frontends always
  // report through the plain clack reporter — never the Ink panel.
  await deployFrontendsIfSafe(clients, env, plan, sourceRef, backendOk, clackReporter());
}

/** Resolve the SourceRef for this action: --ref flag > interactive picker
 * (unless --ci) > default develop tip. --repo/UNITSYNC_REPO short-circuits to
 * local and is rejected in combination with --ref. */
async function resolveActionSourceRef(
  ctx: Pick<RunActionContext, 'commandMode' | 'opts'>,
  repo: string | undefined,
): Promise<SourceRef> {
  const usingLocalOverride = repo !== undefined || process.env.UNITSYNC_REPO !== undefined;

  if (usingLocalOverride && ctx.opts.ref !== undefined) {
    throw new Error('Choose either --ref or --repo/UNITSYNC_REPO, not both.');
  }
  if (usingLocalOverride) return { kind: 'local', path: repoRoot(repo) };

  if (ctx.opts.ref !== undefined) return resolveSourceRef(parseRefFlag(ctx.opts.ref));

  if (ctx.opts.ci) return resolveSourceRef({ kind: 'develop' });

  await ensureManagedClone();
  const catalog = await listRefs(managedClonePath());
  const latest = latestReleaseTag(catalog.releaseTags);
  const request = await pickSourceRef(catalog, latest, repoRoot(undefined));
  return resolveSourceRef(request);
}

function parseRefFlag(value: string): SourceRefRequest {
  if (value === 'develop') return { kind: 'develop' };
  if (value === 'latest') return { kind: 'release', tag: 'latest' };
  return { kind: 'custom', value };
}

async function resolveDeployPlan(ctx: Pick<RunActionContext, 'commandMode' | 'opts'>): Promise<DeployPlan> {
  if (ctx.opts.migrateOnly && (ctx.opts.backendOnly || ctx.opts.skipMigrate)) {
    throw new Error('Choose either --migrate-only or --backend-only/--skip-migrate, not both.');
  }
  if (ctx.opts.migrateOnly) return { deployBackend: false, runMigrate: true, frontends: [] };
  if (ctx.opts.backendOnly || ctx.opts.skipMigrate) return { deployBackend: true, runMigrate: false, frontends: [] };
  if (ctx.commandMode) return { deployBackend: true, runMigrate: true, frontends: [] };
  return pickDeployPlan();
}

function assumeYes(ctx: Pick<RunActionContext, 'opts'>): boolean {
  return ctx.opts.yes || ctx.opts.ci;
}

async function runBackendIfSelected(
  clients: AwsClients,
  env: EnvConfig,
  plan: DeployPlan,
  sourceRef: SourceRef,
  ctx: RunActionContext,
): Promise<boolean> {
  if (!plan.deployBackend && !plan.runMigrate) return true;

  // Reporter selection: command mode, --ci, and any non-TTY output route
  // through clackReporter; an interactive TTY mounts the live Ink deploy panel.
  const runDeploy = makeRunDeploy(clients, env, plan, sourceRef, ctx.opts.keep ?? DEFAULT_PRUNE_KEEP, {
    allowContractMigrations: ctx.opts.allowContractMigrations,
  });

  if (isInteractiveCliSession(ctx)) {
    const outcome = await runDeployView(env.label, runDeploy);
    if (outcome.detached) {
      p.log.info('Detached — the deploy continues on ECS. Use "logs"/"status" to watch it.');
      // The audit record is written inside runDeploy; keep the promise alive so
      // it lands, and swallow its rejection (already recorded).
      void outcome.deploy.catch(() => {});
      // Detached: the backend may still be rolling out on ECS — NOT safe to
      // publish frontends against it yet.
      return false;
    }
    renderDeployResult(outcome.result, plan.deployBackend);
    return outcome.result.ok;
  }

  const result = await runDeploy(clackReporter());
  renderDeployResult(result, plan.deployBackend);
  return result.ok;
}

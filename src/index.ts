#!/usr/bin/env node
/**
 * File: src/index.ts
 * Purpose: Entry point for `uct` (UnitSync Control Tower). Resolves the target
 *   environment, guards the AWS account, and either runs the interactive
 *   wizard (default) or a single command (uct <action> [--env staging]).
 * Consumers: the `uct` bin.
 * Feature: UnitSync deploy control tower — entry point.
 */

import * as p from '@clack/prompts';
import { resolveEnv, type EnvKey } from './config/environments.js';
import { makeClients, assertAccount } from './aws/clients.js';
import { banner } from './ui/theme.js';
import { pickAction, pickBuildTargets, pickDeployPlan, confirmDeploy } from './ui/wizard.js';
import {
  buildTargetsForSelection,
  frontendDeployBlockedReason,
  type BuildTargetKey,
} from './commands/build.js';
import { deployBackend, migrateOnly } from './commands/deploy.js';
import { showStatus } from './commands/status.js';
import { showLogs } from './commands/logs.js';
import { runDoctor } from './commands/doctor.js';
import { rollbackBackend } from './commands/rollback.js';
import { pruneTaskDefinitions } from './commands/prune.js';
import { confirmMigrationSafety } from './commands/migration-safety.js';

interface ParsedArgs {
  readonly action?: string;
  readonly env: EnvKey;
  readonly repo?: string;
  readonly targets?: BuildTargetKey[];
  readonly yes: boolean;
  readonly ci: boolean;
  readonly skipMigrate: boolean;
  readonly migrateOnly: boolean;
  readonly backendOnly: boolean;
  readonly allowContractMigrations: boolean;
  readonly help: boolean;
  readonly sinceMinutes?: number;
  readonly keep?: number;
}

const ALL_BUILD_TARGETS: readonly BuildTargetKey[] = ['backend', 'flyway', 'cac', 'platform', 'docs'];

/** Minimal arg parsing for operator/CI flags; unknown flags fail clearly. */
function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  let env: EnvKey = 'staging';
  let repo: string | undefined;
  let action: string | undefined;
  let targets: BuildTargetKey[] | undefined;
  let yes = false;
  let ci = false;
  let skipMigrate = false;
  let migrateOnlyFlag = false;
  let backendOnly = false;
  let allowContractMigrations = false;
  let help = false;
  let sinceMinutes: number | undefined;
  let keep: number | undefined;

  const addTargets = (raw: string) => {
    targets = dedupe([...(targets ?? []), ...parseTargets(raw)]);
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') help = true;
    else if (a === '--env') env = requireValue(args, ++i, '--env') as EnvKey;
    else if (a?.startsWith('--env=')) env = a.slice('--env='.length) as EnvKey;
    else if (a === '--repo') repo = requireValue(args, ++i, '--repo');
    else if (a?.startsWith('--repo=')) repo = a.slice('--repo='.length);
    else if (a === '--targets' || a === '--target') addTargets(requireValue(args, ++i, a));
    else if (a?.startsWith('--targets=')) addTargets(a.slice('--targets='.length));
    else if (a?.startsWith('--target=')) addTargets(a.slice('--target='.length));
    else if (a === '--yes' || a === '-y') yes = true;
    else if (a === '--ci') ci = true;
    else if (a === '--skip-migrate' || a === '--no-migrate') skipMigrate = true;
    else if (a === '--migrate-only') migrateOnlyFlag = true;
    else if (a === '--backend-only') backendOnly = true;
    else if (a === '--allow-contract-migrations') allowContractMigrations = true;
    else if (a === '--since') sinceMinutes = parsePositiveInt(requireValue(args, ++i, '--since'), '--since');
    else if (a?.startsWith('--since=')) sinceMinutes = parsePositiveInt(a.slice('--since='.length), '--since');
    else if (a === '--keep') keep = parsePositiveInt(requireValue(args, ++i, '--keep'), '--keep');
    else if (a?.startsWith('--keep=')) keep = parsePositiveInt(a.slice('--keep='.length), '--keep');
    else if (a?.startsWith('-')) throw new Error(`Unknown option '${a}'. Use --help for usage.`);
    else if (!action) action = a;
    else throw new Error(`Unexpected argument '${a}'. Use --help for usage.`);
  }
  return {
    ...(action ? { action } : {}),
    env,
    ...(repo ? { repo } : {}),
    ...(targets ? { targets } : {}),
    yes,
    ci,
    skipMigrate,
    migrateOnly: migrateOnlyFlag,
    backendOnly,
    allowContractMigrations,
    help,
    ...(sinceMinutes !== undefined ? { sinceMinutes } : {}),
    ...(keep !== undefined ? { keep } : {}),
  };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv);
  if (opts.help || opts.action === 'help') {
    printHelp();
    return;
  }

  const { action, env: envKey, repo } = opts;
  const env = resolveEnv(envKey); // throws clearly for prod / unknown

  const clients = makeClients(env);
  if (requiresAccount(action, opts)) {
    await assertAccount(clients, env); // fail fast on wrong account / no login
  }

  // Command mode — run one action and exit.
  if (action) {
    await runAction(action, clients, env, repo, { commandMode: true, opts });
    return;
  }

  // Interactive mode.
  process.stdout.write(banner(env.label));
  p.intro('UnitSync Control Tower');
  // eslint-disable-next-line no-constant-condition
  for (;;) {
    const choice = await pickAction();
    if (choice === 'quit') break;
    await runAction(choice, clients, env, repo, { commandMode: false, opts });
  }
  p.outro('Tower out.');
}

/** Dispatch one action (shared by interactive + command mode). */
async function runAction(
  action: string,
  clients: ReturnType<typeof makeClients>,
  env: ReturnType<typeof resolveEnv>,
  repo: string | undefined,
  ctx: { commandMode: boolean; opts: ParsedArgs },
): Promise<void> {
  const assumeYes = ctx.opts.yes || ctx.opts.ci;
  const pruneKeep = ctx.opts.keep ?? 20;
  switch (action) {
    case 'status':
      await showStatus(clients, env);
      break;
    case 'logs':
      await showLogs(clients, env, ctx.opts.sinceMinutes ?? 10);
      break;
    case 'doctor':
      await runDoctor(clients, env);
      break;
    case 'rollback':
      await rollbackBackend(clients, env, assumeYes);
      break;
    case 'prune':
      await pruneTaskDefinitions(clients, env, pruneKeep, assumeYes);
      break;
    case 'build': {
      const targets = ctx.opts.targets ?? (ctx.opts.ci ? ['backend', 'flyway'] : await pickBuildTargets());
      if (targets.length === 0) {
        p.log.info('No build targets selected.');
        break;
      }
      const built = await buildTargetsForSelection(clients, env, targets, repo);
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
      break;
    }
    case 'migrate':
    case 'deploy': {
      const plan =
        action === 'migrate'
          ? { deployBackend: false, runMigrate: true }
          : await resolveDeployPlan(ctx);
      if (!plan.deployBackend && !plan.runMigrate) {
        p.log.info('Nothing selected to deploy.');
        break;
      }
      if (!assumeYes && !(await confirmDeploy(env.label, plan))) {
        p.cancel('Deploy cancelled.');
        break;
      }
      if (plan.runMigrate) {
        const safety = await confirmMigrationSafety(clients, env, repo, {
          allowContractMigrations: ctx.opts.allowContractMigrations,
          ci: ctx.opts.ci,
        });
        if (!safety.ok) {
          p.cancel('Deploy cancelled by migration safety preflight.');
          process.exitCode = 1;
          break;
        }
      }

      const requiredTargets: BuildTargetKey[] = [
        ...(plan.deployBackend ? (['backend'] as const) : []),
        ...(plan.runMigrate ? (['flyway'] as const) : []),
      ];
      const built = await buildTargetsForSelection(clients, env, requiredTargets, repo);
      const backendRef = built.images.find((b) => b.target === 'backend')?.ref;
      const migrateRef = built.images.find((b) => b.target === 'flyway')?.ref;
      if (plan.deployBackend && !backendRef) throw new Error('build did not produce a backend image');
      if (plan.runMigrate && !migrateRef) throw new Error('build did not produce a flyway image');

      const result = plan.deployBackend
        ? await deployBackend(clients, env, {
            runMigrate: plan.runMigrate,
            backendImage: backendRef ?? '',
            migrateImage: migrateRef ?? '',
            pruneKeep,
          })
        : await migrateOnly(clients, env, migrateRef ?? '', pruneKeep);
      renderDeployResult(result, plan.deployBackend);
      break;
    }
    default:
      p.log.error(`Unknown action '${action}'. Try: deploy migrate build status logs doctor rollback prune`);
      process.exitCode = 1;
  }
}

async function resolveDeployPlan(ctx: {
  commandMode: boolean;
  opts: ParsedArgs;
}): Promise<{ deployBackend: boolean; runMigrate: boolean }> {
  if (ctx.opts.migrateOnly && (ctx.opts.backendOnly || ctx.opts.skipMigrate)) {
    throw new Error('Choose either --migrate-only or --backend-only/--skip-migrate, not both.');
  }
  if (ctx.opts.migrateOnly) return { deployBackend: false, runMigrate: true };
  if (ctx.opts.backendOnly || ctx.opts.skipMigrate) return { deployBackend: true, runMigrate: false };
  if (ctx.commandMode) return { deployBackend: true, runMigrate: true };
  return pickDeployPlan();
}

function renderDeployResult(
  result: Awaited<ReturnType<typeof deployBackend>>,
  deployedBackend: boolean,
): void {
  if (result.ok) {
    if (deployedBackend) p.log.success(`Deployed ${result.deployedTaskDef ?? ''} — smoke green.`);
    else p.log.success('Migration completed; no backend rollout attempted.');
    return;
  }
  p.log.error(
    `Deploy failed at '${result.failedStage}'.${result.rolledBackTo ? ` Rolled back to ${result.rolledBackTo}.` : ''}`,
  );
  process.exitCode = 1;
}

function requireValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (!value || value.startsWith('-')) throw new Error(`${flag} requires a value.`);
  return value;
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${flag} must be a positive integer.`);
  return value;
}

function parseTargets(raw: string): BuildTargetKey[] {
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const parsed: BuildTargetKey[] = [];
  for (const value of values) {
    if (value === 'all') parsed.push(...ALL_BUILD_TARGETS);
    else if (value === 'frontends') parsed.push('cac', 'platform', 'docs');
    else if (isBuildTarget(value)) parsed.push(value);
    else throw new Error(`Unknown build target '${value}'. Use: backend, flyway, cac, platform, docs, frontends, all.`);
  }
  return parsed;
}

function isBuildTarget(value: string): value is BuildTargetKey {
  return (ALL_BUILD_TARGETS as readonly string[]).includes(value);
}

function dedupe<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function requiresAccount(action: string | undefined, opts: ParsedArgs): boolean {
  if (!action) return true; // interactive mode can pick any AWS-backed action
  if (action === 'help') return false;
  if (action === 'build' && opts.targets) {
    return opts.targets.some((target) => target === 'backend' || target === 'flyway');
  }
  return ['deploy', 'migrate', 'build', 'status', 'logs', 'doctor', 'rollback', 'prune'].includes(action);
}

function printHelp(): void {
  process.stdout.write(`UnitSync Control Tower (uct)

Usage:
  uct                              Interactive operator cockpit
  uct deploy [options]             Build, migrate, roll backend, smoke, prune
  uct migrate [options]            Build Flyway image and run migration gate only
  uct build [options]              Build selected backend images/frontends
  uct status | doctor | logs       Read-only staging operations
  uct rollback [options]           Roll backend to previous ACTIVE revision
  uct prune [options]              Deregister stale task-definition revisions

Options:
  --env staging                    Target environment (production is unavailable)
  --repo PATH                      App repo path (default: ~/dev/unitsync)
  --targets LIST                   Build targets: backend,flyway,cac,platform,docs,frontends,all
  --yes, -y                        Skip confirmation gates for write commands
  --ci                             Noninteractive mode; implies --yes
  --skip-migrate, --no-migrate     Deploy backend without running Flyway
  --migrate-only                   With deploy, run only the migration gate
  --backend-only                   With deploy, roll backend without Flyway
  --allow-contract-migrations      Override additive-only migration preflight
  --since MINUTES                  Logs lookback window (default: 10)
  --keep COUNT                     Task-definition revisions to keep per family (default: 20)
  --help, -h                       Show this help
`);
}

main().catch((err) => {
  p.log.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

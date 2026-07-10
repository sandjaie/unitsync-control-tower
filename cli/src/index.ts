#!/usr/bin/env node
/**
 * File: cli/src/index.ts
 * Purpose: Entry point for `uct` (UnitSync Control Tower). Resolves the target
 *   environment, guards the AWS account, and either runs the interactive
 *   wizard (default) or a single command (uct <action> [--env staging]).
 * Consumers: (none)
 * Feature: UnitSync deploy control tower — entry point.
 */

import * as p from '@clack/prompts';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolveEnv, type FrontendAppKey, type EnvConfig } from '../../backend/src/config/environments.js';
import { makeClients, assertAccount, SsoExpiredError, type AwsClients } from '../../backend/src/aws/clients.js';
import { spawn } from 'node:child_process';
import { banner } from './ui/theme.js';
import { runShell } from './ui/shell/Shell.js';
import { pickBuildTargets, pickDeployPlan, confirmDeploy, pickSourceRef } from './ui/wizard.js';
import { runDashboard } from './ui/dashboard/Dashboard.js';
import {
  buildTargetsForSelection,
  frontendDeployBlockedReason,
} from '../../backend/src/commands/build.js';
import { DEFAULT_PRUNE_KEEP } from '../../backend/src/commands/deploy.js';
import { clackReporter } from './ui/deploy-view/reporter.js';
import { runDeployView } from './ui/deploy-view/run.js';
import { repoRoot } from '../../backend/src/build/docker.js';
import {
  resolveSourceRef,
  materializeSourceRef,
  listRefs,
  latestReleaseTag,
  ensureManagedClone,
  managedClonePath,
  type SourceRef,
  type SourceRefRequest,
} from '../../backend/src/build/source-ref.js';
import { configureAudit } from '../../backend/src/audit.js';
import {
  makeRunDeploy,
  renderDeployResult,
  deployFrontendsIfSafe,
} from './commands/deploy-orchestration.js';
import { deployDryRun, rollbackDryRun, pruneDryRun, buildDryRun } from './commands/dry-run.js';
import { showStatus } from './commands/status.js';
import { showLogs } from './commands/logs.js';
import { runDoctor } from './commands/doctor.js';
import { rollbackBackend, rollbackBackendInteractive } from './commands/rollback.js';
import { pruneTaskDefinitions, pruneTaskDefinitionsInteractive } from './commands/prune.js';
import { parseArgs, type ParsedArgs } from './cli/args.js';

/** Run `aws sso login --profile <profile>` interactively (it opens a browser),
 * resolving true on a clean exit. `stdio: 'inherit'` so the device-code URL and
 * prompts reach the operator directly. */
function runSsoLogin(profile: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('aws', ['sso', 'login', '--profile', profile], { stdio: 'inherit' });
    child.on('error', () => resolve(false)); // `aws` not on PATH (e.g. aws-vault/granted wrappers)
    child.on('close', (code) => resolve(code === 0));
  });
}

/**
 * assertAccount, but when the failure is an expired SSO session AND we're in an
 * interactive TTY (not --ci, not command mode), offer to run `aws sso login`
 * and retry EXACTLY once. Confirm-first (never auto-spawn): the login opens a
 * blocking browser flow and `aws` may be a wrapper — the operator decides. Any
 * non-SSO failure, non-TTY, --ci, declined, or a failed/second login rethrows
 * so the top-level handler prints it and exits.
 */
async function ensureAccount(
  clients: AwsClients,
  env: EnvConfig,
  interactive: boolean,
): Promise<void> {
  try {
    await assertAccount(clients, env);
  } catch (e) {
    if (!(e instanceof SsoExpiredError) || !interactive) throw e;
    p.log.warn(e.message);
    const go = await p.confirm({ message: `Run \`aws sso login --profile ${env.profile}\` now?` });
    if (p.isCancel(go) || !go) throw e;
    if (!(await runSsoLogin(env.profile))) {
      throw new Error(
        `\`aws sso login --profile ${env.profile}\` did not complete — run it manually and retry.`,
        { cause: e },
      );
    }
    await assertAccount(clients, env); // one retry; a real misconfig throws and stops here
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv);
  if (opts.help || opts.action === 'help') {
    printHelp();
    return;
  }
  if (opts.version || opts.action === 'version') {
    process.stdout.write(`${packageVersion()}\n`);
    return;
  }

  const { action, env: envKey, repo } = opts;
  const env = resolveEnv(envKey); // throws clearly for prod / unknown
  configureAudit({ echo: opts.ci }); // CI wrapper captures audit JSON on stdout

  const clients = makeClients(env);
  if (requiresAccount(action)) {
    // Interactive (no command action, not --ci, real TTY) → offer to run
    // `aws sso login` on an expired session; otherwise fail fast.
    const interactive = !action && !opts.ci && Boolean(process.stdout.isTTY);
    await ensureAccount(clients, env, interactive);
  }

  // Command mode — run one action and exit.
  if (action) {
    await runAction(action, clients, env, repo, { commandMode: true, opts });
    return;
  }

  // Interactive mode. The Ink shell has no dry-run screens, and its deploy path
  // does NOT consult opts.dryRun — so `uct --dry-run` with no subcommand would
  // silently perform a real deploy. Reject it loudly instead of mutating; the
  // no-mutation preview lives in command mode (`uct deploy --dry-run`).
  if (rejectsInteractiveDryRun(opts)) {
    p.log.error('--dry-run is not supported in interactive mode. Run a command instead, e.g. `uct deploy --dry-run`.');
    process.exitCode = 1;
    return;
  }
  process.stdout.write(banner(env.label, env.region));
  await runShell(clients, env, { ...(repo !== undefined ? { repo } : {}), opts });
}

/** Source and compiled entry points have one different directory level. */
function packageVersion(): string {
  const require = createRequire(import.meta.url);
  for (const candidate of ['../../package.json', '../../../package.json']) {
    try {
      return (require(candidate) as { version: string }).version;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new Error('Cannot locate the unitsync-control-tower package metadata.');
}

/** Pure guard (exported for tests): interactive mode has no dry-run screens, so
 * `uct --dry-run` with no subcommand must be rejected rather than silently
 * performing a real deploy. Only fires for a dry-run with no action. */
export function rejectsInteractiveDryRun(opts: ParsedArgs): boolean {
  return Boolean(opts.dryRun) && !opts.action;
}

/** Dispatch one action (shared by interactive + command mode). Exported for
 * the dispatch-level dry-run tests — the dryRun branches ARE the no-mutation
 * promise and must be testable end-to-end. */
export async function runAction(
  action: string,
  clients: ReturnType<typeof makeClients>,
  env: ReturnType<typeof resolveEnv>,
  repo: string | undefined,
  // statusDeps: test seam only — lets the dispatch-level status test inject
  // the same smokeFn stub showStatus/runDoctor already accept, so it never
  // fires real HTTPS probes from the test runner.
  ctx: { commandMode: boolean; opts: ParsedArgs; statusDeps?: Parameters<typeof showStatus>[3] },
): Promise<void> {
  const assumeYes = ctx.opts.yes || ctx.opts.ci;
  const pruneKeep = ctx.opts.keep ?? DEFAULT_PRUNE_KEEP;
  // --dry-run must never be silently ignored: read-only actions reject it
  // (fail closed), and every write action below implements a preview.
  if (ctx.opts.dryRun && ['status', 'logs', 'doctor'].includes(action)) {
    throw new Error(`--dry-run is not applicable to the read-only '${action}' action.`);
  }
  switch (action) {
    case 'status':
      // Command mode keeps the one-shot/JSON contract; the interactive menu
      // opens the live dashboard (Esc/q returns here).
      if (ctx.commandMode) await showStatus(clients, env, ctx.opts.json, ctx.statusDeps ?? {});
      else await runDashboard(clients, env);
      break;
    case 'logs':
      await showLogs(clients, env, ctx.opts.sinceMinutes ?? 10);
      break;
    case 'doctor':
      await runDoctor(clients, env, ctx.opts.json);
      break;
    case 'rollback': {
      if (ctx.opts.dryRun) {
        await rollbackDryRun(clients, env);
        break;
      }
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      if (interactiveTty) await rollbackBackendInteractive(clients, env);
      else await rollbackBackend(clients, env, assumeYes);
      break;
    }
    case 'prune': {
      if (ctx.opts.dryRun) {
        await pruneDryRun(clients, env, pruneKeep);
        break;
      }
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      if (interactiveTty) await pruneTaskDefinitionsInteractive(clients, env, pruneKeep);
      else await pruneTaskDefinitions(clients, env, pruneKeep, assumeYes);
      break;
    }
    case 'build': {
      const sourceRef = await resolveActionSourceRef(ctx, repo);
      const targets = ctx.opts.targets ?? (ctx.opts.ci ? ['backend', 'flyway'] : await pickBuildTargets());
      if (ctx.opts.dryRun) {
        // A build IS a push to shared ECR — silent ignore of --dry-run here
        // would be a real cloud mutation under a mutate-nothing flag.
        await buildDryRun(env, sourceRef, targets);
        break;
      }
      if (targets.length === 0) {
        p.log.info('No build targets selected.');
        break;
      }
      // Pass clackReporter (not the silent default): its stageLog writes each
      // docker/npm line to stdout, so `uct build` still shows build output. The
      // build helpers pipe output through onLine → reporter.stageLog; with the
      // silent default those lines would be dropped (the build would go dark).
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
      break;
    }
    case 'migrate':
    case 'deploy': {
      const sourceRef = await resolveActionSourceRef(ctx, repo);
      const plan =
        action === 'migrate'
          ? { deployBackend: false, runMigrate: true, frontends: [] as FrontendAppKey[] }
          : await resolveDeployPlan(ctx);
      if (!plan.deployBackend && !plan.runMigrate && plan.frontends.length === 0) {
        p.log.info('Nothing selected to deploy.');
        break;
      }
      if (ctx.opts.dryRun) {
        // Read-only preview; a real run's build already pushes, so a dry run
        // must stop before building. No confirm gate — nothing will mutate.
        await deployDryRun(clients, env, sourceRef, plan, {
          allowContractMigrations: ctx.opts.allowContractMigrations,
        });
        break;
      }
      if (!assumeYes && !(await confirmDeploy(env, plan, await materializeSourceRef(sourceRef)))) {
        p.cancel('Deploy cancelled.');
        break;
      }
      // Frontends must NOT publish against a backend/schema that failed to roll
      // out (or is still rolling out on ECS after a detached run). When a
      // backend/migrate was ticked, capture whether it succeeded here; a
      // frontends-only run has no backend to gate on.
      let backendOk = true;
      // Backend/migrate rollout — skipped entirely for a frontends-only run
      // (those never build/roll ECS, they route through deployFrontends below).
      if (plan.deployBackend || plan.runMigrate) {

      // Reporter selection: command mode, --ci, and any non-TTY output route
      // through clackReporter — byte-for-byte today's spinner/note output; an
      // interactive TTY mounts the live Ink deploy panel instead. Both paths
      // run the SAME runDeploy closure so the audit trail is identical.
      // The deploy sequence itself lives in commands/deploy-orchestration.ts,
      // shared with the interactive shell (ui/shell/Shell.tsx) so it can't drift.
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      const runDeploy = makeRunDeploy(clients, env, plan, sourceRef, pruneKeep, {
        allowContractMigrations: ctx.opts.allowContractMigrations,
      });

      if (interactiveTty) {
        const outcome = await runDeployView(env.label, runDeploy);
        if (outcome.detached) {
          p.log.info('Detached — the deploy continues on ECS. Use "logs"/"status" to watch it.');
          // The audit record is written inside runDeploy; keep the promise
          // alive so it lands, and swallow its rejection (already recorded).
          void outcome.deploy.catch(() => {});
          // Detached: the backend may still be rolling out on ECS — NOT safe to
          // publish frontends against it yet.
          backendOk = false;
        } else {
          backendOk = outcome.result.ok;
          renderDeployResult(outcome.result, plan.deployBackend);
        }
      } else {
        const result = await runDeploy(clackReporter());
        backendOk = result.ok;
        renderDeployResult(result, plan.deployBackend);
      }
      }

      // Frontends share the one resolved sourceRef. The Ink deploy view (if any)
      // is scoped to runDeploy above and has unmounted by now, so frontends
      // always report through the plain clack reporter — never the Ink panel.
      await deployFrontendsIfSafe(clients, env, plan, sourceRef, backendOk, clackReporter());
      break;
    }
    default:
      p.log.error(`Unknown action '${action}'. Try: deploy migrate build status logs doctor rollback prune`);
      process.exitCode = 1;
  }
}

/** Resolve the SourceRef for this action: --ref flag > interactive picker
 * (unless --ci) > default develop tip. --repo/UNITSYNC_REPO (either one, not
 * just the --repo flag) short-circuits to 'local' and is rejected in
 * combination with --ref. */
async function resolveActionSourceRef(
  ctx: { commandMode: boolean; opts: ParsedArgs },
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

async function resolveDeployPlan(ctx: {
  commandMode: boolean;
  opts: ParsedArgs;
}): Promise<{ deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] }> {
  if (ctx.opts.migrateOnly && (ctx.opts.backendOnly || ctx.opts.skipMigrate)) {
    throw new Error('Choose either --migrate-only or --backend-only/--skip-migrate, not both.');
  }
  if (ctx.opts.migrateOnly) return { deployBackend: false, runMigrate: true, frontends: [] };
  if (ctx.opts.backendOnly || ctx.opts.skipMigrate) return { deployBackend: true, runMigrate: false, frontends: [] };
  if (ctx.commandMode) return { deployBackend: true, runMigrate: true, frontends: [] };
  return pickDeployPlan();
}

export function requiresAccount(action: string | undefined): boolean {
  if (!action) return true; // interactive mode can pick any AWS-backed action
  if (action === 'help') return false;
  // Every build now mutates the cloud: backend/flyway push to ECR, frontends
  // upload an artifact to S3 — so `build` always needs the account guard first.
  // (Previously frontend-only builds were purely local; that carve-out is gone.)
  return ['deploy', 'migrate', 'build', 'status', 'logs', 'doctor', 'rollback', 'prune'].includes(action);
}

function printHelp(): void {
  process.stdout.write(`UnitSync Control Tower (uct)

Usage:
  uct                              Interactive operator cockpit
  uct deploy [options]             Build, migrate, roll backend, smoke, prune
  uct migrate [options]            Build Flyway image and run migration gate only
  uct build [options]              Build selected backend images/frontends
  uct version | --version          Print the uct version
  uct status | doctor | logs       Read-only staging operations
  uct rollback [options]           Roll backend to previous ACTIVE revision
  uct prune [options]              Deregister stale task-definition revisions

Options:
  --env staging                    Target environment (production is unavailable)
  --repo PATH                      Local app repo path, as-is (default: ~/dev/unitsync); no fetch
  --ref VALUE                      unitsync-core ref to build: develop, latest, a tag, branch, or sha
                                    (fetched via a managed clone; mutually exclusive with --repo)
  --targets LIST                   Build targets: backend,flyway,cac,platform,frontends,all
  --yes, -y                        Skip confirmation gates for write commands
  --ci                             Noninteractive mode; implies --yes
  --skip-migrate, --no-migrate     Deploy backend without running Flyway
  --migrate-only                   With deploy, run only the migration gate
  --backend-only                   With deploy, roll backend without Flyway
  --allow-contract-migrations      Override additive-only migration preflight
  --dry-run                        Print what deploy/migrate/rollback/prune WOULD do; mutate nothing
  --json                           Machine-readable output for status/doctor
  --since MINUTES                  Logs lookback window (default: 10)
  --keep COUNT                     Task-definition revisions to keep per family (default: 20, minimum 2)
  --version, -V                    Print the uct version
  --help, -h                       Show this help
`);
}

// Run only when executed as the entry point (bin/dist, tsx src, or the npm
// link symlink — hence realpath). Importing this module (dispatch tests) must
// never launch the CLI.
const invokedAsEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invokedAsEntry) {
  // Backstop for the interactive Ink shell: its screens fire async work from
  // effects/handlers that can't be awaited by main(). A guarded site is the
  // first line of defence (see Shell.tsx), but any future unguarded
  // `void asyncThing()` would otherwise crash the process on Node ≥22. Report
  // and exit non-zero instead of dying with a raw stack trace. Registered only
  // when run as the CLI so importing this module (tests) installs no global.
  process.on('unhandledRejection', (reason) => {
    p.log.error(`Unexpected error: ${reason instanceof Error ? reason.message : String(reason)}`);
    process.exit(1);
  });
  main().catch((err) => {
    p.log.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

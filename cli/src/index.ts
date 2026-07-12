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
import { resolveEnv, type EnvConfig } from '../../backend/src/config/environments.js';
import { makeClients, assertAccount, SsoExpiredError, type AwsClients } from '../../backend/src/aws/clients.js';
import { spawn } from 'node:child_process';
import { banner } from './ui/theme.js';
import { runShell } from './ui/shell/Shell.js';
import {
  handleBuildAction,
  handleDoctorAction,
  handleLogsAction,
  handleMigrateOrDeployAction,
  handlePruneAction,
  handleRollbackAction,
  handleStatusAction,
  isInteractiveCliSession,
  type RunActionContext,
} from './commands/run-action-handlers.js';
import { parseArgs, type ParsedArgs } from './cli/args.js';
import { configureAudit } from '../../backend/src/audit.js';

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
    const interactive = isInteractiveCliSession({ commandMode: Boolean(action), opts });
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
  ctx: RunActionContext,
): Promise<void> {
  // --dry-run must never be silently ignored: read-only actions reject it
  // (fail closed), and every write action below implements a preview.
  if (ctx.opts.dryRun && ['status', 'logs', 'doctor'].includes(action)) {
    throw new Error(`--dry-run is not applicable to the read-only '${action}' action.`);
  }
  switch (action) {
    case 'status':
      await handleStatusAction(clients, env, ctx);
      break;
    case 'logs':
      await handleLogsAction(clients, env, ctx);
      break;
    case 'doctor':
      await handleDoctorAction(clients, env, ctx);
      break;
    case 'rollback':
      await handleRollbackAction(clients, env, ctx);
      break;
    case 'prune':
      await handlePruneAction(clients, env, ctx);
      break;
    case 'build':
      await handleBuildAction(clients, env, repo, ctx);
      break;
    case 'migrate':
    case 'deploy':
      await handleMigrateOrDeployAction(action, clients, env, repo, ctx);
      break;
    default:
      p.log.error(`Unknown action '${action}'. Try: deploy migrate build status logs doctor rollback prune`);
      process.exitCode = 1;
  }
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

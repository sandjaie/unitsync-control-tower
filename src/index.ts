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
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolveEnv, type FrontendAppKey, type EnvConfig } from './config/environments.js';
import { makeClients, assertAccount, SsoExpiredError, type AwsClients } from './aws/clients.js';
import { spawn } from 'node:child_process';
import { banner } from './ui/theme.js';
import { runShell } from './ui/shell/Shell.js';
import { pickBuildTargets, pickDeployPlan, confirmDeploy, pickSourceRef } from './ui/wizard.js';
import { runDashboard } from './ui/dashboard/Dashboard.js';
import {
  buildTargetsForSelection,
  frontendDeployBlockedReason,
  type BuildTargetKey,
} from './commands/build.js';
import { deployBackend, migrateOnly, DEFAULT_PRUNE_KEEP, type DeployResult } from './commands/deploy.js';
import { deployFrontends, type FrontendDeployResult } from './commands/deploy-frontend.js';
import { clackReporter, type DeployReporter } from './ui/deploy-view/reporter.js';
import { runDeployView } from './ui/deploy-view/run.js';
import { repoRoot } from './build/docker.js';
import {
  resolveSourceRef,
  materializeSourceRef,
  listRefs,
  latestReleaseTag,
  ensureManagedClone,
  managedClonePath,
  sourceRefLabel,
  type SourceRef,
  type SourceRefRequest,
} from './build/source-ref.js';
import { configureAudit, recordAudit, buildDeployAuditRecord, buildFrontendDeployAuditRecord } from './audit.js';
import { deployDryRun, rollbackDryRun, pruneDryRun, buildDryRun } from './commands/dry-run.js';
import { showStatus } from './commands/status.js';
import { showLogs } from './commands/logs.js';
import { runDoctor } from './commands/doctor.js';
import { rollbackBackend, rollbackBackendInteractive } from './commands/rollback.js';
import { pruneTaskDefinitions, pruneTaskDefinitionsInteractive } from './commands/prune.js';
import { confirmMigrationSafety } from './commands/migration-safety.js';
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
    // ../package.json resolves from both src/ (tsx) and dist/ (built).
    const pkg = createRequire(import.meta.url)('../package.json') as { version: string };
    process.stdout.write(`${pkg.version}\n`);
    return;
  }

  const { action, env: envKey, repo } = opts;
  const env = resolveEnv(envKey); // throws clearly for prod / unknown
  configureAudit({ echo: opts.ci }); // CI wrapper captures audit JSON on stdout

  const clients = makeClients(env);
  if (requiresAccount(action, opts)) {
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
  if (opts.dryRun) {
    p.log.error('--dry-run is not supported in interactive mode. Run a command instead, e.g. `uct deploy --dry-run`.');
    process.exitCode = 1;
    return;
  }
  process.stdout.write(banner(env.label, env.region));
  await runShell(clients, env, { ...(repo !== undefined ? { repo } : {}), opts });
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
      const built = await buildTargetsForSelection(clients, env, targets, sourceRef);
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
      if (plan.runMigrate) {
        const safety = await confirmMigrationSafety(clients, env, sourceRef, {
          allowContractMigrations: ctx.opts.allowContractMigrations,
          ci: ctx.opts.ci,
        });
        if (!safety.ok) {
          p.cancel('Deploy cancelled by migration safety preflight.');
          process.exitCode = 1;
          break;
        }
      }

      // Reporter selection: command mode, --ci, and any non-TTY output route
      // through clackReporter — byte-for-byte today's spinner/note output; an
      // interactive TTY mounts the live Ink deploy panel instead. Both paths
      // run the SAME runDeploy closure so the audit trail is identical.
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      const auditAction = plan.deployBackend ? ('deploy' as const) : ('migrate' as const);
      const requiredTargets: BuildTargetKey[] = [
        ...(plan.deployBackend ? (['backend'] as const) : []),
        ...(plan.runMigrate ? (['flyway'] as const) : []),
      ];

      // NOTE: interactive mode uses Shell.tsx's runDeployOrMigrate, which mirrors this exact sequence. Keep both in sync (command mode = here, interactive = Shell).
      const runDeploy = async (reporter: DeployReporter): Promise<DeployResult> => {
        const built = await buildTargetsForSelection(clients, env, requiredTargets, sourceRef, reporter);
        const backendRef = built.images.find((b) => b.target === 'backend')?.ref;
        const migrateRef = built.images.find((b) => b.target === 'flyway')?.ref;
        if (plan.deployBackend && !backendRef) throw new Error('build did not produce a backend image');
        if (plan.runMigrate && !migrateRef) throw new Error('build did not produce a flyway image');
        const auditImages = [backendRef, migrateRef].filter((ref): ref is string => Boolean(ref));
        try {
          const result = plan.deployBackend
            ? await deployBackend(clients, env, {
                runMigrate: plan.runMigrate,
                backendImage: backendRef ?? '',
                migrateImage: migrateRef ?? '',
                pruneKeep,
              }, { reporter })
            : await migrateOnly(clients, env, migrateRef ?? '', pruneKeep, { reporter });
          recordAudit(
            buildDeployAuditRecord({
              envKey: env.key,
              action: auditAction,
              result,
              images: auditImages,
              ...(built.gitSha ? { gitSha: built.gitSha } : {}),
              ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}),
            }),
          );
          return result;
        } catch (e) {
          // Thrown paths (in-flight refusal, register failure after a migration
          // was applied, …) are exactly what forensics needs recorded (UCT-5).
          recordAudit({
            env: env.key,
            action: auditAction,
            ok: false,
            images: auditImages,
            ...(built.gitSha ? { gitSha: built.gitSha } : {}),
            ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}),
            detail: `threw: ${(e as Error).message}`,
          });
          throw e;
        }
      };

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
        const reporter = clackReporter();
        const result = await runDeploy(reporter);
        backendOk = result.ok;
        renderDeployResult(result, plan.deployBackend);
      }
      }

      // Frontends share the one resolved sourceRef. The Ink deploy view (if any)
      // is scoped to runDeploy above and has unmounted by now, so frontends
      // always report through the plain clack reporter — never the Ink panel.
      // Gate: a frontends-only run is always safe; when a backend/migrate was
      // also ticked, only publish the UI after that rollout actually completed
      // (not failed, not detached) so we never ship UI against a backend/schema
      // that wasn't rolled out or is still in flight on ECS.
      const frontendsSafeToRun = (!plan.deployBackend && !plan.runMigrate) || backendOk;
      if (plan.frontends.length > 0 && frontendsSafeToRun) {
        const feResults = await deployFrontends(
          clients,
          env,
          { apps: plan.frontends, sourceRef },
          { reporter: clackReporter() },
        );
        renderFrontendResults(feResults);
        // UCT-5: the S3/CloudFront mutations must be audited too.
        recordAudit(
          buildFrontendDeployAuditRecord({
            envKey: env.key,
            results: feResults,
            sourceRefLabel: sourceRefLabel(sourceRef),
          }),
        );
      } else if (plan.frontends.length > 0) {
        p.log.warn(
          'Skipping frontend deploy — backend deploy did not complete successfully (or was detached). Re-run frontends after the backend succeeds.',
        );
        if (process.exitCode === undefined) process.exitCode = 1;
      }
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

/** Print each frontend deploy outcome: bucket + up/stale counts on success,
 *  failing stage + reason on failure. */
function renderFrontendResults(results: FrontendDeployResult[]): void {
  for (const r of results) {
    if (r.ok) {
      p.log.success(
        `${r.key} → ${r.bucket}  ✓ synced (${r.uploaded ?? 0} up · ${r.deleted ?? 0} stale) · invalidated /index.html`,
      );
    } else {
      p.log.error(`${r.key} failed at ${r.failedStage}: ${r.reason}`);
    }
  }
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
  uct version | --version          Print the uct version
  uct status | doctor | logs       Read-only staging operations
  uct rollback [options]           Roll backend to previous ACTIVE revision
  uct prune [options]              Deregister stale task-definition revisions

Options:
  --env staging                    Target environment (production is unavailable)
  --repo PATH                      Local app repo path, as-is (default: ~/dev/unitsync); no fetch
  --ref VALUE                      unitsync-core ref to build: develop, latest, a tag, branch, or sha
                                    (fetched via a managed clone; mutually exclusive with --repo)
  --targets LIST                   Build targets: backend,flyway,cac,platform,docs,frontends,all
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

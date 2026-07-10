/**
 * File: cli/src/commands/dry-run.ts
 * Purpose: `--dry-run` previews for the write commands (UCT-6) — answer
 *   "what would this do" from read-only lookups only, then stop. Nothing here
 *   builds, pushes, registers, runs, rolls, or deregisters anything; the
 *   account guard still runs before any of these (index.ts).
 * Consumers: cli/src/index.ts
 * Feature: UnitSync deploy control tower — dry-run previews.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import { frontendApp, type EnvConfig, type FrontendAppKey } from '../../../backend/src/config/environments.js';
import { assertNoRolloutInFlight, previousBackendRevision, liveTaskDef, pruneCandidates } from '../../../backend/src/aws/ecs.js';
import { assertAppRepo, buildTargets } from '../../../backend/src/build/docker.js';
import { materializeSourceRef, sourceRefLabel, type SourceRef } from '../../../backend/src/build/source-ref.js';
import { gitSha } from '../../../backend/src/commands/build.js';
import { scanCandidateMigrations } from '../../../backend/src/commands/migration-safety.js';
import { shortArn } from '../../../backend/src/format.js';

/**
 * Preview a deploy/migrate: resolved repo + SHA, images that WOULD be built,
 * source-only migration hints, in-flight state, and the revision that would be
 * captured as the revert target. Exits before any build or mutation — a real
 * Flyway plan needs an ECS task, and a build already pushes to ECR.
 */
export async function deployDryRun(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
  plan: { deployBackend: boolean; runMigrate: boolean; frontends?: FrontendAppKey[] },
  options: { allowContractMigrations?: boolean } = {},
): Promise<void> {
  const frontends = plan.frontends ?? [];
  const root = await materializeSourceRef(sourceRef);
  assertAppRepo(root);
  const sha = gitSha(root);
  const targets = buildTargets(env);
  const wouldBuild = [
    ...(plan.deployBackend ? [`backend (${targets.backend.dockerfile}, context repo-root)`] : []),
    ...(plan.runMigrate ? [`flyway (${targets.flyway.dockerfile}, context backend/)`] : []),
  ];

  const lines: string[] = [
    `source ref  ${sourceRefLabel(sourceRef)}`,
    `repo        ${root}`,
    `git sha     ${sha}`,
    `would build ${wouldBuild.join(' + ')} → push to ${env.ecr.registry}`,
  ];

  // Blocking conditions set a failure exit code so a CI wrapper can use the
  // preview as a machine preflight without scraping text.
  let blocking = false;

  if (plan.runMigrate) {
    const scan = await scanCandidateMigrations(clients, env, sourceRef);
    if (scan.findings.length === 0) {
      lines.push(
        `source hint scanned ${scan.scannedFiles.length} possible migration file(s) — no contract SQL; ` +
          'the real run asks Flyway which migrations are Pending',
      );
    } else if (options.allowContractMigrations) {
      lines.push(
        `source hint ${scan.findings.length} possible CONTRACT finding(s) — ` +
          '--allow-contract-migrations supplied; the real run still checks Flyway Pending rows: ' +
          `${scan.findings
            .map((f) => `${f.file} (${f.rule})`)
            .join('; ')}`,
      );
    } else {
      lines.push(
        `source hint ${scan.findings.length} possible CONTRACT finding(s), not authoritative: ` +
          `${scan.findings.map((f) => `${f.file} (${f.rule})`).join('; ')}; ` +
          'the real run blocks only when Flyway reports those files as Pending',
      );
    }
  }

  try {
    const live = await assertNoRolloutInFlight(clients, env);
    lines.push(`service     settled on ${shortArn(live)} — a deploy would capture it as the revert target`);
  } catch (e) {
    if (plan.deployBackend) {
      blocking = true;
      lines.push(`service     BLOCKING — a deploy would refuse: ${(e as Error).message}`);
    } else {
      // Parity with reality: migrate-only deliberately has NO in-flight guard
      // (no UpdateService to arbitrate; Flyway holds its own DB lock).
      lines.push(
        `service     (informational — migrate-only does not refuse): ${(e as Error).message}`,
      );
    }
  }

  if (plan.deployBackend) {
    lines.push(
      'would then  ' +
        'render owned task definitions → validate task secrets → ' +
        (plan.runMigrate ? 'run the Flyway hard gate → ' : '') +
        'register owned backend revision → roll with circuit breaker → verify settled → smoke → prune',
    );
  } else {
    lines.push(
      'would then  render Flyway task definition → validate task secrets → ' +
        'register fresh Flyway revision → RunTask → gate on exit 0',
    );
  }
  // Frontends deploy through S3/CloudFront, not ECS — preview them from config
  // (an app absent from env.frontends.apps is not provisioned).
  for (const key of frontends) {
    const app = frontendApp(env, key);
    lines.push(
      app
        ? `frontend    would deploy ${key}: build → sync s3://${app.bucket} → invalidate ${app.distributionId}`
        : `frontend    would SKIP ${key} (not provisioned)`,
    );
  }

  if (blocking) {
    lines.push('exit 1      blocking condition(s) above — the real run would not proceed');
    process.exitCode = 1;
  }
  const label = plan.deployBackend || frontends.length > 0 ? 'deploy' : 'migrate';
  p.note(lines.join('\n'), `DRY RUN — ${label} (nothing built or mutated)`);
}

/** Preview a build: what would be built and pushed where. A real build IS a
 * push to shared ECR, so the dry run resolves and reports only. */
export async function buildDryRun(
  env: EnvConfig,
  sourceRef: SourceRef,
  targets: readonly string[],
): Promise<void> {
  const root = await materializeSourceRef(sourceRef);
  assertAppRepo(root);
  const sha = gitSha(root);
  const all = buildTargets(env);
  const wanted = targets.filter((t): t is 'backend' | 'flyway' => t === 'backend' || t === 'flyway');
  const frontends = targets.filter((t) => t === 'cac' || t === 'platform');
  const lines = [
    `source ref  ${sourceRefLabel(sourceRef)}`,
    `repo        ${root}`,
    `git sha     ${sha}`,
    ...wanted.map(
      (t) => `would build ${t} (${all[t].dockerfile}, context ${all[t].context}) → push to ${env.ecr.registry}/${all[t].repo}`,
    ),
    ...frontends.map((t) => `would build ${t} locally (frontend artifact — no push; deploy via S3/CloudFront from the deploy command)`),
    ...(wanted.length + frontends.length === 0 ? ['would build (nothing selected)'] : []),
  ];
  p.note(lines.join('\n'), 'DRY RUN — build (nothing built or pushed)');
}

/** Preview a rollback: the live revision and the computed revert target. */
export async function rollbackDryRun(clients: AwsClients, env: EnvConfig): Promise<void> {
  const live = await liveTaskDef(clients, env);
  const prev = await previousBackendRevision(clients, env, live);
  p.note(
    prev
      ? `would roll ${shortArn(live)} → ${shortArn(prev)} (with post-roll verification)`
      : `live is ${shortArn(live)}; NO previous ACTIVE revision — rollback would refuse`,
    'DRY RUN — rollback (nothing mutated)',
  );
}

/** Preview a prune: exactly which revisions would be deregistered. */
export async function pruneDryRun(
  clients: AwsClients,
  env: EnvConfig,
  keep: number,
): Promise<void> {
  const candidates = await pruneCandidates(clients, env, keep);
  const lines = candidates.map((c) => {
    const doomed = c.wouldDeregister.map(shortArn).join(', ') || '(nothing)';
    return `${c.family}\n  keep ${c.kept.length} (window: newest ${keep}${c.kept.length > keep ? ' + the live revision' : ''})\n  would deregister ${c.wouldDeregister.length}: ${doomed}`;
  });
  p.note(lines.join('\n'), `DRY RUN — prune (nothing deregistered)`);
}

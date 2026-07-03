/**
 * File: src/commands/dry-run.ts
 * Purpose: `--dry-run` previews for the write commands (UCT-6) — answer
 *   "what would this do" from read-only lookups only, then stop. Nothing here
 *   builds, pushes, registers, runs, rolls, or deregisters anything; the
 *   account guard still runs before any of these (index.ts).
 * Consumers: index.ts.
 * Feature: UnitSync deploy control tower — dry-run previews.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import { assertNoRolloutInFlight, previousBackendRevision, liveTaskDef, pruneCandidates } from '../aws/ecs.js';
import { repoRoot, assertAppRepo, buildTargets } from '../build/docker.js';
import { gitSha } from './build.js';
import { scanCandidateMigrations } from './migration-safety.js';
import { shortArn } from '../ui/format.js';

/**
 * Preview a deploy/migrate: resolved repo + SHA, images that WOULD be built,
 * migration-preflight findings, in-flight state, and the revision that would
 * be captured as the revert target. Exits before any build or mutation —
 * a build already pushes to ECR, so a dry run must not build.
 */
export async function deployDryRun(
  clients: AwsClients,
  env: EnvConfig,
  repoOverride: string | undefined,
  plan: { deployBackend: boolean; runMigrate: boolean },
): Promise<void> {
  const root = repoRoot(repoOverride);
  assertAppRepo(root);
  const sha = gitSha(root);
  const targets = buildTargets(env);
  const wouldBuild = [
    ...(plan.deployBackend ? [`backend (${targets.backend.dockerfile}, context repo-root)`] : []),
    ...(plan.runMigrate ? [`flyway (${targets.flyway.dockerfile}, context backend/)`] : []),
  ];

  const lines: string[] = [
    `repo        ${root}`,
    `git sha     ${sha}`,
    `would build ${wouldBuild.join(' + ')} → push to ${env.ecr.registry}`,
  ];

  if (plan.runMigrate) {
    const scan = await scanCandidateMigrations(clients, env, repoOverride);
    lines.push(
      `preflight   scanned ${scan.scannedFiles.length} migration file(s) — ` +
        (scan.findings.length === 0
          ? 'no contract SQL'
          : `${scan.findings.length} CONTRACT finding(s): ${scan.findings
              .map((f) => `${f.file} (${f.rule})`)
              .join('; ')}`),
    );
  }

  try {
    const live = await assertNoRolloutInFlight(clients, env);
    lines.push(`service     settled on ${shortArn(live)} — a deploy would capture it as the revert target`);
  } catch (e) {
    lines.push(`service     ${(e as Error).message}`);
  }

  if (plan.deployBackend) {
    lines.push(
      'would then  register new backend revision → roll with circuit breaker → verify settled → smoke → prune',
    );
  } else {
    lines.push('would then  register fresh flyway revision → RunTask → gate on exit 0');
  }
  p.note(lines.join('\n'), `DRY RUN — ${plan.deployBackend ? 'deploy' : 'migrate'} (nothing built or mutated)`);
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
    return `${c.family}\n  keep ${c.kept.length}: newest ${keep}${c.kept.length > keep ? ' + live revision' : ''}\n  would deregister ${c.wouldDeregister.length}: ${doomed}`;
  });
  p.note(lines.join('\n'), `DRY RUN — prune (nothing deregistered)`);
}

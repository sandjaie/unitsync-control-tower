/**
 * File: src/commands/status.ts
 * Purpose: Print a rich read-only status snapshot of the backend service —
 *   counts, rollout state, running tasks, RDS, secret reachability, the
 *   live image's pushed ECR tag/sha (best-effort), and the HTTP health
 *   probes. Absorbs aws-ops.sh `status`/`health`.
 * Consumers: index.ts (interactive menu + `status` command),
 *   ui/dashboard/snapshot-diff.ts, ui/dashboard/Dashboard.tsx.
 * Feature: UnitSync deploy control tower — status command.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import { serviceStatus, runningTasks, rdsStatus, type ServiceStatus, type TaskStatus } from '../aws/status.js';
import { liveBackendImage } from '../aws/ecs.js';
import { imageTagsForDigest } from '../aws/ecr.js';
import { deployTagSha } from '../build/docker.js';
import { smoke } from '../aws/health.js';
import type { ProbeResult } from '../aws/health.js';
import { glyph, c, httpGlyph } from '../ui/theme.js';
import { shortArn, countsConverged, breakerLabel, rdsAvailable, taskHealthy } from '../ui/format.js';

/** The live backend image's pushed tag + the sha extracted from it, when
 * derivable. The tag itself already visually encodes which ref kind built
 * it (develop-…/release-…/ref-…/local-…, see build/docker.ts deployTag) —
 * shown as-is rather than re-parsed into a full SourceRef, since a raw ECR
 * tag has no reachable git history to resolve a label/branch name back from
 * once the source ref that built it may no longer exist. */
async function liveImageTag(clients: AwsClients, env: EnvConfig): Promise<{ tag: string; sha: string } | null> {
  try {
    const image = await liveBackendImage(clients, env);
    const digest = image.match(/@(sha256:[0-9a-f]{64})$/)?.[1];
    if (!digest) return null;
    const tags = await imageTagsForDigest(clients, env, env.ecr.backendRepo, digest);
    for (const tag of tags) {
      const sha = deployTagSha(tag);
      if (sha) return { tag, sha };
    }
    return null;
  } catch {
    // Best-effort: status must still render if this lookup fails (e.g. the
    // live image predates the tag scheme, or ECR/ECS is briefly unreachable).
    return null;
  }
}

/** One consistent snapshot of everything the status views show. Shared by
 * the one-shot command and the live dashboard so the two can never drift. */
export interface StatusSnapshot {
  readonly service: ServiceStatus;
  readonly tasks: TaskStatus[];
  readonly rds: { readonly status: string; readonly endpoint: string | undefined };
  readonly health: { readonly ok: boolean; readonly results: ProbeResult[] };
  readonly image: { readonly tag: string; readonly sha: string } | null;
  readonly fetchedAt: string;
}

export async function fetchStatusSnapshot(
  clients: AwsClients,
  env: EnvConfig,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<StatusSnapshot> {
  const [service, tasks, rds, health, image] = await Promise.all([
    serviceStatus(clients, env),
    runningTasks(clients, env),
    rdsStatus(clients, env),
    (deps.smokeFn ?? smoke)(env),
    liveImageTag(clients, env),
  ]);
  return { service, tasks, rds, health, image, fetchedAt: new Date().toISOString() };
}

/** Render the full status snapshot to the terminal (or as JSON for the CI
 * wrapper/dashboards — the typed objects, no text scraping). */
export async function showStatus(
  clients: AwsClients,
  env: EnvConfig,
  json = false,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<void> {
  const { service: svc, tasks, rds, health, image } = await fetchStatusSnapshot(clients, env, deps);

  if (json) {
    process.stdout.write(
      `${JSON.stringify({ env: env.key, service: svc, tasks, rds, health, image })}\n`,
    );
    return;
  }

  const counts = `${svc.running}/${svc.desired}`;
  // Predicates/words shared with the dashboard via ui/format.ts — the two
  // views must agree on WHAT is converged/healthy, coloring stays per-view.
  const countGlyph = countsConverged(svc) ? glyph.ok : glyph.warn;

  const lines = [
    `${c.label('service')}   ${svc.status}   ${countGlyph} ${counts} running   ${c.label('rollout')} ${svc.rollout}`,
    `${c.label('taskDef')}   ${shortArn(svc.taskDef)}`,
    ...(image ? [`${c.label('image')}     ${image.tag}   (sha ${image.sha})`] : []),
    `${c.label('breaker')}   ${svc.circuitBreakerEnabled ? c.ok(breakerLabel(true)) : c.warn(breakerLabel(false))}`,
    `${c.label('rds')}       ${rdsAvailable(rds.status) ? glyph.ok : glyph.warn} ${rds.status}`,
    ...tasks.map(
      (t) =>
        `${c.label('task')}      ${taskHealthy(t.health) ? glyph.ok : glyph.warn} ${t.lastStatus}/${t.health}   ${t.startedAt ?? ''}`,
    ),
    ...health.results.map((r) => `${c.label('http')}      ${r.path} ${httpGlyph(r.status)}`),
  ];
  p.note(lines.join('\n'), `${env.label} backend`);
}

/**
 * File: src/commands/status.ts
 * Purpose: Print a rich read-only status snapshot of the backend service —
 *   counts, rollout state, running tasks, RDS, secret reachability, the
 *   live image's pushed ECR tag/sha (best-effort), and the HTTP health
 *   probes — plus, per provisioned frontend app, the deployed identity stamp
 *   (index.html `uct-version` metadata), its last-modified age, and the
 *   CloudFront propagation state. Absorbs aws-ops.sh `status`/`health`.
 * Consumers: index.ts (interactive menu + `status` command),
 *   ui/dashboard/snapshot-diff.ts, ui/dashboard/Dashboard.tsx.
 * Feature: UnitSync deploy control tower — status command.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import { frontendApp, type EnvConfig, type FrontendAppKey } from '../config/environments.js';
import { serviceStatus, runningTasks, rdsStatus, type ServiceStatus, type TaskStatus } from '../aws/status.js';
import { liveBackendImage } from '../aws/ecs.js';
import { imageTagsForDigest } from '../aws/ecr.js';
import { headObject } from '../aws/s3.js';
import { distributionStatus } from '../aws/cloudfront.js';
import { deployTagSha } from '../build/docker.js';
import { smoke } from '../aws/health.js';
import type { ProbeResult } from '../aws/health.js';
import { glyph, c, httpGlyph } from '../ui/theme.js';
import { shortArn, countsConverged, breakerLabel, rdsAvailable, taskHealthy } from '../ui/format.js';
import { relativeAge } from '../ui/dashboard/snapshot-diff.js';
import { FRONTEND_KEYS } from '../ui/wizard.js';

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

/** Per-app deployed-frontend state for the status FRONTENDS section. `version`
 * is the `uct-version` stamp on index.html (null → 'not yet stamped'); `error` is set
 * when a per-app read failed, so the row shows the failure inline. */
export interface FrontendStatus {
  readonly key: FrontendAppKey;
  readonly version: string | null;
  readonly lastModified: string | null;
  readonly cloudfront: {
    readonly status: string | undefined;
    readonly enabled: boolean | undefined;
    // True while a cache invalidation is still propagating — edges may still
    // serve the OLD index.html despite a fresh S3 stamp (see distributionStatus).
    readonly invalidating: boolean;
  };
  readonly error?: string;
}

/** One consistent snapshot of everything the status views show. Shared by
 * the one-shot command and the live dashboard so the two can never drift. */
export interface StatusSnapshot {
  readonly service: ServiceStatus;
  readonly tasks: TaskStatus[];
  readonly rds: { readonly status: string; readonly endpoint: string | undefined };
  readonly health: { readonly ok: boolean; readonly results: ProbeResult[] };
  readonly image: { readonly tag: string; readonly sha: string } | null;
  readonly frontends: FrontendStatus[];
  readonly fetchedAt: string;
}

/** Per provisioned Vite app: the deployed stamp (index.html 'uct-version'
 * metadata), its last-modified time, and the CloudFront propagation state.
 * Best-effort like liveImageTag — gated off entirely when frontend deploy is
 * disabled, and a per-app read failure is captured in that row's `error`
 * (never thrown), so status still renders the backend + the other apps. */
async function frontendStatuses(clients: AwsClients, env: EnvConfig): Promise<FrontendStatus[]> {
  if (!env.frontends.deployEnabled) return [];
  const out: FrontendStatus[] = [];
  for (const key of FRONTEND_KEYS) {
    const app = frontendApp(env, key);
    if (!app) continue; // unprovisioned in this env — not shown
    try {
      const [head, cf] = await Promise.all([
        headObject(clients, app.bucket, 'index.html'),
        distributionStatus(clients, app.distributionId),
      ]);
      out.push({
        key,
        version: head.metadata['uct-version'] ?? null,
        lastModified: head.lastModified?.toISOString() ?? null,
        cloudfront: cf,
      });
    } catch (e) {
      out.push({
        key,
        version: null,
        lastModified: null,
        cloudfront: { status: undefined, enabled: undefined, invalidating: false },
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return out;
}

export async function fetchStatusSnapshot(
  clients: AwsClients,
  env: EnvConfig,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<StatusSnapshot> {
  const [service, tasks, rds, health, image, frontends] = await Promise.all([
    serviceStatus(clients, env),
    runningTasks(clients, env),
    rdsStatus(clients, env),
    (deps.smokeFn ?? smoke)(env),
    liveImageTag(clients, env),
    frontendStatuses(clients, env),
  ]);
  return { service, tasks, rds, health, image, frontends, fetchedAt: new Date().toISOString() };
}

/** The plain display cells for one FRONTENDS row — the words the terminal and
 * dashboard both show (coloring stays per-view). `error` non-null signals the
 * failure case; the caller colours it. Pure + exported so a unit test pins the
 * version→'not yet stamped', lastModified→age|'—', and status→'CF …'|'CF —' fallbacks
 * without mocking clack. */
export function frontendRowCells(
  f: FrontendStatus,
  nowMs: number,
): { key: string; version: string; age: string; cf: string; error: string | null } {
  // While an invalidation is propagating, that's the load-bearing signal (edges
  // may still serve the old index.html) — surface it ahead of the config status.
  const cf = f.cloudfront.invalidating
    ? 'CF invalidating'
    : f.cloudfront.status
      ? `CF ${f.cloudfront.status}`
      : 'CF —';
  return {
    key: f.key.padEnd(9),
    version: f.version ?? 'not yet stamped',
    age: f.lastModified ? `${relativeAge(f.lastModified, nowMs)} ago` : '—',
    cf,
    error: f.error ?? null,
  };
}

/** Render the full status snapshot to the terminal (or as JSON for the CI
 * wrapper/dashboards — the typed objects, no text scraping). */
export async function showStatus(
  clients: AwsClients,
  env: EnvConfig,
  json = false,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<void> {
  // Both this destructure AND the --json object below hand-list fields —
  // `frontends` MUST appear in both or it silently drops from one surface.
  const { service: svc, tasks, rds, health, image, frontends } = await fetchStatusSnapshot(clients, env, deps);

  if (json) {
    process.stdout.write(
      `${JSON.stringify({ env: env.key, service: svc, tasks, rds, health, image, frontends })}\n`,
    );
    return;
  }

  const counts = `${svc.running}/${svc.desired}`;
  // Predicates/words shared with the dashboard via ui/format.ts — the two
  // views must agree on WHAT is converged/healthy, coloring stays per-view.
  const countGlyph = countsConverged(svc) ? glyph.ok : glyph.warn;

  const now = Date.now();
  const feRows = frontends.map((f) => {
    const cells = frontendRowCells(f, now);
    if (cells.error) return `${c.label(`  ${cells.key}`)} ${glyph.warn} ${cells.error}`;
    return `  ${cells.key} ${cells.version}   ${cells.age}   ${cells.cf}`;
  });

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
    ...(feRows.length ? [c.label('FRONTENDS'), ...feRows] : []),
  ];
  p.note(lines.join('\n'), `${env.label} backend`);
}

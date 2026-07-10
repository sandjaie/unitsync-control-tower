/**
 * File: backend/src/commands/status.ts
 * Purpose: Print a rich read-only status snapshot of the backend service —
 *   counts, rollout state, running tasks, RDS, secret reachability, the
 *   live image's pushed ECR tag/sha (best-effort), and the HTTP health
 *   probes — plus, per provisioned frontend app, the deployed identity stamp
 *   (index.html `uct-version` metadata), its last-modified age, and the
 *   CloudFront propagation state. Absorbs aws-ops.sh `status`/`health`.
 * Consumers: cli/src/commands/status.ts
 * Feature: UnitSync deploy control tower — status command.
 */

import type { AwsClients } from '../aws/clients.js';
import { FRONTEND_KEYS, frontendApp, type EnvConfig, type FrontendAppKey } from '../config/environments.js';
import { serviceStatus, runningTasks, rdsStatus, type ServiceStatus, type TaskStatus } from '../aws/status.js';
import { liveBackendImage } from '../aws/ecs.js';
import { imageTagsForDigest, isBuildVersionTag } from '../aws/ecr.js';
import { headObject } from '../aws/s3.js';
import { distributionStatus } from '../aws/cloudfront.js';
import { deployTagSha } from '../build/docker.js';
import { smoke } from '../aws/health.js';
import type { ProbeResult } from '../aws/health.js';

/** The live backend image declared by the service task definition, plus its
 * pushed tag + source sha when ECR metadata makes them derivable. The tag
 * itself already visually encodes which ref kind built
 * it (develop-…/release-…/ref-…/local-…, see build/docker.ts deployTag) —
 * shown as-is rather than re-parsed into a full SourceRef, since a raw ECR
 * tag has no reachable git history to resolve a label/branch name back from
 * once the source ref that built it may no longer exist. */
async function liveImageStatus(
  clients: AwsClients,
  env: EnvConfig,
): Promise<LiveImageStatus | null> {
  let image: string;
  try {
    image = await liveBackendImage(clients, env);
  } catch {
    return null;
  }
  const digest = image.match(/@(sha256:[0-9a-f]{64})$/)?.[1] ?? null;
  if (!digest) return { ref: image, digest, tag: null, sha: null };
  try {
    const tags = (await imageTagsForDigest(clients, env, env.ecr.backendRepo, digest)).sort();
    const sourceTag = tags.find((tag) => deployTagSha(tag));
    return {
      ref: image,
      digest,
      tag: tags.find(isBuildVersionTag) ?? sourceTag ?? tags[0] ?? null,
      sha: sourceTag ? deployTagSha(sourceTag) : null,
    };
  } catch {
    // ECR metadata is best-effort. The task-definition ref remains useful and
    // must still render when the image predates the tag scheme or ECR is down.
    return { ref: image, digest, tag: null, sha: null };
  }
}

export interface LiveImageStatus {
  readonly ref: string;
  readonly digest: string | null;
  readonly tag: string | null;
  readonly sha: string | null;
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
  readonly image: LiveImageStatus | null;
  readonly frontends: FrontendStatus[];
  readonly fetchedAt: string;
}

/** Per provisioned Vite app: the deployed stamp (index.html 'uct-version'
 * metadata), its last-modified time, and the CloudFront propagation state.
 * Best-effort like liveImageStatus — gated off entirely when frontend deploy is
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
    liveImageStatus(clients, env),
    frontendStatuses(clients, env),
  ]);
  return { service, tasks, rds, health, image, frontends, fetchedAt: new Date().toISOString() };
}

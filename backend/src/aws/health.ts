/**
 * File: backend/src/aws/health.ts
 * Purpose: HTTP liveness/readiness probes against the public ALB — /healthz
 *   (200 = process up) and /readyz (200 = DB+Redis reachable, 503 = not).
 *   Used by the post-deploy smoke gate and the status/doctor commands.
 * Consumers: backend/src/commands/deploy-stages.ts, backend/src/commands/deploy.ts, backend/src/commands/doctor.ts, backend/src/commands/status.ts, cli/src/commands/doctor.ts, cli/src/commands/status.ts
 * Feature: UnitSync deploy control tower — health probes.
 */

import type { EnvConfig } from '../config/environments.js';

export interface ProbeResult {
  readonly path: string;
  readonly url: string;
  readonly status: number; // 0 = unreachable
  readonly ok: boolean;
}

/** Probe one path with a timeout; status 0 means unreachable (DNS/TLS/connect). */
async function probe(env: EnvConfig, path: string, timeoutMs = 15000): Promise<ProbeResult> {
  const url = `https://${env.api.baseHost}/${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return { path, url, status: res.status, ok: res.status === 200 };
  } catch {
    return { path, url, status: 0, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** Probe /healthz + /readyz. `ok` is true only when BOTH return 200. */
export async function smoke(env: EnvConfig): Promise<{ ok: boolean; results: ProbeResult[] }> {
  const results = await Promise.all([probe(env, 'healthz'), probe(env, 'readyz')]);
  return { ok: results.every((r) => r.ok), results };
}

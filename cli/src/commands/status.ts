/**
 * File: cli/src/commands/status.ts
 * Purpose: Render the backend status read model for the fallback CLI.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/dashboard/DashboardBody.tsx, cli/src/ui/dashboard/snapshot-diff.ts, cli/src/ui/dashboard/use-dashboard-poll.ts
 * Feature: UnitSync control tower fallback CLI.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../backend/src/config/environments.js';
import {
  fetchStatusSnapshot,
  type FrontendStatus,
  type StatusSnapshot,
} from '../../../backend/src/commands/status.js';
import type { smoke } from '../../../backend/src/aws/health.js';
import { relativeAge } from '../ui/dashboard/snapshot-diff.js';
import { glyph, c, httpGlyph } from '../ui/theme.js';
import { shortArn, countsConverged, breakerLabel, rdsAvailable, taskHealthy } from '../ui/format.js';

export { fetchStatusSnapshot, type StatusSnapshot };

export function frontendRowCells(
  frontend: FrontendStatus,
  nowMs: number,
): { key: string; version: string; age: string; cf: string; error: string | null } {
  const cf = frontend.cloudfront.invalidating
    ? 'CF invalidating'
    : frontend.cloudfront.status
      ? `CF ${frontend.cloudfront.status}`
      : 'CF —';
  return {
    key: frontend.key.padEnd(9),
    version: frontend.version ?? 'not yet stamped',
    age: frontend.lastModified ? `${relativeAge(frontend.lastModified, nowMs)} ago` : '—',
    cf,
    error: frontend.error ?? null,
  };
}

export async function showStatus(
  clients: AwsClients,
  env: EnvConfig,
  json = false,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<void> {
  const { service: svc, tasks, rds, health, image, frontends } = await fetchStatusSnapshot(clients, env, deps);
  if (json) {
    process.stdout.write(`${JSON.stringify({ env: env.key, service: svc, tasks, rds, health, image, frontends })}\n`);
    return;
  }
  const counts = `${svc.running}/${svc.desired}`;
  const countGlyph = countsConverged(svc) ? glyph.ok : glyph.warn;
  const feRows = frontends.map((frontend) => {
    const cells = frontendRowCells(frontend, Date.now());
    return cells.error
      ? `${c.label(`  ${cells.key}`)} ${glyph.warn} ${cells.error}`
      : `  ${cells.key} ${cells.version}   ${cells.age}   ${cells.cf}`;
  });
  p.note([
    `${c.label('service')}   ${svc.status}   ${countGlyph} ${counts} running   ${c.label('rollout')} ${svc.rollout}`,
    `${c.label('taskDef')}   ${shortArn(svc.taskDef)}`,
    ...(image ? [
      `${c.label('image')}     ${image.tag ?? image.ref}${image.sha ? `   (sha ${image.sha})` : ''}`,
    ] : []),
    `${c.label('breaker')}   ${svc.circuitBreakerEnabled ? c.ok(breakerLabel(true)) : c.warn(breakerLabel(false))}`,
    `${c.label('rds')}       ${rdsAvailable(rds.status) ? glyph.ok : glyph.warn} ${rds.status}`,
    ...tasks.map((task) => `${c.label('task')}      ${taskHealthy(task.health) ? glyph.ok : glyph.warn} ${task.lastStatus}/${task.health}   ${task.startedAt ?? ''}`),
    ...health.results.map((result) => `${c.label('http')}      ${result.path} ${httpGlyph(result.status)}`),
    ...(feRows.length ? [c.label('FRONTENDS'), ...feRows] : []),
  ].join('\n'), `${env.label} backend`);
}

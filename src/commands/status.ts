/**
 * File: src/commands/status.ts
 * Purpose: Print a rich read-only status snapshot of the backend service —
 *   counts, rollout state, running tasks, RDS, secret reachability, and the
 *   HTTP health probes. Absorbs aws-ops.sh `status`/`health`.
 * Consumers: index.ts (interactive menu + `status` command).
 * Feature: UnitSync deploy control tower — status command.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import { serviceStatus, runningTasks, rdsStatus } from '../aws/status.js';
import { smoke } from '../aws/health.js';
import { glyph, c, httpGlyph } from '../ui/theme.js';
import { shortArn } from '../ui/format.js';

/** Render the full status snapshot to the terminal (or as JSON for the CI
 * wrapper/dashboards — the typed objects, no text scraping). */
export async function showStatus(
  clients: AwsClients,
  env: EnvConfig,
  json = false,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<void> {
  const [svc, tasks, rds, health] = await Promise.all([
    serviceStatus(clients, env),
    runningTasks(clients, env),
    rdsStatus(clients, env),
    (deps.smokeFn ?? smoke)(env),
  ]);

  if (json) {
    process.stdout.write(
      `${JSON.stringify({ env: env.key, service: svc, tasks, rds, health })}\n`,
    );
    return;
  }

  const counts = `${svc.running}/${svc.desired}`;
  const countGlyph = svc.running === svc.desired ? glyph.ok : glyph.warn;

  const lines = [
    `${c.label('service')}   ${svc.status}   ${countGlyph} ${counts} running   ${c.label('rollout')} ${svc.rollout}`,
    `${c.label('taskDef')}   ${shortArn(svc.taskDef)}`,
    `${c.label('breaker')}   ${svc.circuitBreakerEnabled ? c.ok('enabled') : c.warn('disabled (INFRA-GAP-14)')}`,
    `${c.label('rds')}       ${rds.status === 'available' ? glyph.ok : glyph.warn} ${rds.status}`,
    ...tasks.map(
      (t) =>
        `${c.label('task')}      ${t.health === 'HEALTHY' ? glyph.ok : glyph.warn} ${t.lastStatus}/${t.health}   ${t.startedAt ?? ''}`,
    ),
    ...health.results.map((r) => `${c.label('http')}      ${r.path} ${httpGlyph(r.status)}`),
  ];
  p.note(lines.join('\n'), `${env.label} backend`);
}

/**
 * File: cli/src/commands/doctor.ts
 * Purpose: Render the backend doctor report for the fallback CLI.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/dispatch-resolved-action.ts
 * Feature: UnitSync control tower fallback CLI.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../backend/src/config/environments.js';
import { fetchDoctorReport } from '../../../backend/src/commands/doctor.js';
import type { smoke } from '../../../backend/src/aws/health.js';
import { glyph, c } from '../ui/theme.js';

export async function runDoctor(
  clients: AwsClients,
  env: EnvConfig,
  json = false,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<void> {
  const report = await fetchDoctorReport(clients, env, deps);
  if (json) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return;
  }
  p.note(report.checks
    .map((check) => `${check.ok ? glyph.ok : glyph.err} ${c.bold(check.name.padEnd(16))} ${c.dim(check.detail)}`)
    .join('\n'), `Doctor — ${env.label}`);
  const failed = report.checks.length - report.checks.filter((check) => check.ok).length;
  if (report.ok) p.log.success('All preflight checks passed.');
  else p.log.warn(`${failed} check(s) need attention — see above.`);
}

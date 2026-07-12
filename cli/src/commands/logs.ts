/**
 * File: cli/src/commands/logs.ts
 * Purpose: Print a recent window of the backend's CloudWatch logs. Absorbs
 *   aws-ops.sh `logs` (the non-follow path). A live tail is a future addition.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/dispatch-resolved-action.ts
 * Feature: UnitSync deploy control tower — logs command.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../backend/src/aws/clients.js';
import { backendLogGroupName, type EnvConfig } from '../../../backend/src/config/environments.js';
import { logGroupExists, recentLogs } from '../../../backend/src/aws/logs.js';
import { c } from '../ui/theme.js';

/** Print the last `sinceMinutes` of backend logs (default 10). */
export async function showLogs(
  clients: AwsClients,
  env: EnvConfig,
  sinceMinutes = 10,
): Promise<void> {
  if (!(await logGroupExists(clients, env))) {
    p.log.error(`Log group '${backendLogGroupName(env)}' not found — is the backend deployed?`);
    return;
  }
  const lines = await recentLogs(clients, env, sinceMinutes * 60 * 1000);
  if (lines.length === 0) {
    p.log.info(`No log events in the last ${sinceMinutes}m.`);
    return;
  }
  for (const line of lines) {
    const ts = new Date(line.timestamp).toISOString().replace('T', ' ').slice(0, 19);
    process.stdout.write(`${c.dim(ts)}  ${line.message}\n`);
  }
}

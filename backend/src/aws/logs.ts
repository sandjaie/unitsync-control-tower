/**
 * File: backend/src/aws/logs.ts
 * Purpose: CloudWatch Logs reads for the backend service — recent-window
 *   fetches (the ops surface absorbed from aws-ops.sh `logs`; a live tail is a
 *   possible future addition).
 * Consumers: backend/src/commands/deploy-stages.ts, backend/src/commands/doctor.ts, backend/src/commands/migration-safety.ts, cli/src/commands/logs.ts
 * Feature: UnitSync deploy control tower — CloudWatch log reads.
 */

import {
  FilterLogEventsCommand,
  DescribeLogGroupsCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import type { AwsClients } from './clients.js';
import {
  backendLogGroupName,
  flywayLogGroupName,
  type EnvConfig,
} from '../config/environments.js';

export interface LogLine {
  readonly timestamp: number;
  readonly message: string;
}

/** True if the backend log group exists (guards a clearer error than a raw 404). */
export async function logGroupExists(clients: AwsClients, env: EnvConfig): Promise<boolean> {
  const group = backendLogGroupName(env);
  const res = await clients.logs.send(
    new DescribeLogGroupsCommand({ logGroupNamePrefix: group }),
  );
  return (res.logGroups ?? []).some((g) => g.logGroupName === group);
}

/** Fetch log events since `sinceMs` ago (default 10 min). Chronological order. */
export async function recentLogs(
  clients: AwsClients,
  env: EnvConfig,
  sinceMs = 10 * 60 * 1000,
): Promise<LogLine[]> {
  return recentLogsSince(clients, env, Date.now() - sinceMs);
}

/** Fetch log events since an absolute epoch timestamp in milliseconds. */
export async function recentLogsSince(
  clients: AwsClients,
  env: EnvConfig,
  startTime: number,
): Promise<LogLine[]> {
  const out: LogLine[] = [];
  let nextToken: string | undefined;
  do {
    const res = await clients.logs.send(
      new FilterLogEventsCommand({
        logGroupName: backendLogGroupName(env),
        startTime,
        ...(nextToken ? { nextToken } : {}),
      }),
    );
    for (const e of res.events ?? []) {
      if (e.timestamp !== undefined && e.message !== undefined) {
        out.push({ timestamp: e.timestamp, message: e.message.trimEnd() });
      }
    }
    nextToken = res.nextToken;
  } while (nextToken);
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

/** Read the complete output of one stopped Flyway task. CloudWatch creation
 * can lag ECS STOPPED briefly, so retry only the expected empty/not-found case. */
export async function flywayTaskLog(
  clients: AwsClients,
  env: EnvConfig,
  taskArn: string,
  options: { readonly attempts?: number; readonly delayMs?: number } = {},
): Promise<string> {
  const taskId = taskArn.split('/').pop();
  if (!taskId) throw new Error(`Invalid Flyway task ARN: ${taskArn}`);
  const stream = `flyway/${env.ecs.flywayContainer}/${taskId}`;
  const attempts = options.attempts ?? 20;
  let output = '';

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const result = await clients.logs.send(new FilterLogEventsCommand({
        logGroupName: flywayLogGroupName(env),
        logStreamNames: [stream],
      }));
      output = (result.events ?? [])
        .map((event) => event.message ?? '')
        .filter(Boolean)
        .join('\n');
      if (output.includes('"operation"') && output.lastIndexOf('}') > output.indexOf('{')) return output;
    } catch (error) {
      if ((error as { name?: string }).name !== 'ResourceNotFoundException') throw error;
    }
    if (attempt + 1 < attempts) await delay(options.delayMs ?? 500);
  }
  if (output) return output;
  throw new Error(`Flyway task ${taskId} produced no readable CloudWatch output.`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * File: backend/src/aws/status.ts
 * Purpose: Read-only ECS service/task state for the status + doctor commands
 *   (the ops surface being absorbed from aws-ops.sh). Pure reads, no writes.
 * Consumers: backend/src/commands/doctor.ts, backend/src/commands/status.ts
 * Feature: UnitSync deploy control tower — service status reads.
 */

import {
  DescribeServicesCommand,
  ListTasksCommand,
  DescribeTasksCommand,
} from '@aws-sdk/client-ecs';
import { DescribeDBInstancesCommand } from '@aws-sdk/client-rds';
import { DescribeSecretCommand } from '@aws-sdk/client-secrets-manager';
import type { AwsClients } from './clients.js';
import type { EnvConfig } from '../config/environments.js';

export interface ServiceStatus {
  readonly status: string;
  readonly desired: number;
  readonly running: number;
  readonly pending: number;
  readonly taskDef: string;
  readonly rollout: string;
  readonly circuitBreakerEnabled: boolean;
}

export interface TaskStatus {
  readonly taskArn: string;
  readonly lastStatus: string;
  readonly health: string;
  readonly startedAt?: string;
}

/** Service rollout snapshot: counts, active deployment state, breaker config. */
export async function serviceStatus(clients: AwsClients, env: EnvConfig): Promise<ServiceStatus> {
  const res = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: env.ecs.cluster, services: [env.ecs.service] }),
  );
  const svc = res.services?.[0];
  if (!svc) throw new Error(`Service '${env.ecs.service}' not found`);
  const primary = svc.deployments?.find((d) => d.status === 'PRIMARY');
  return {
    status: svc.status ?? 'UNKNOWN',
    desired: svc.desiredCount ?? 0,
    running: svc.runningCount ?? 0,
    pending: svc.pendingCount ?? 0,
    taskDef: svc.taskDefinition ?? '(none)',
    rollout: primary?.rolloutState ?? 'UNKNOWN',
    circuitBreakerEnabled:
      svc.deploymentConfiguration?.deploymentCircuitBreaker?.enable ?? false,
  };
}

/** Running tasks for the service, with health + start time. */
export async function runningTasks(clients: AwsClients, env: EnvConfig): Promise<TaskStatus[]> {
  const list = await clients.ecs.send(
    new ListTasksCommand({ cluster: env.ecs.cluster, serviceName: env.ecs.service }),
  );
  const arns = list.taskArns ?? [];
  if (arns.length === 0) return [];
  const desc = await clients.ecs.send(
    new DescribeTasksCommand({ cluster: env.ecs.cluster, tasks: arns }),
  );
  return (desc.tasks ?? []).map((t) => ({
    taskArn: t.taskArn ?? '(none)',
    lastStatus: t.lastStatus ?? 'UNKNOWN',
    health: t.healthStatus ?? 'UNKNOWN',
    ...(t.startedAt ? { startedAt: t.startedAt.toISOString() } : {}),
  }));
}

/** RDS availability + resolved endpoint (endpoint is deploy-time data). */
export async function rdsStatus(
  clients: AwsClients,
  env: EnvConfig,
): Promise<{ status: string; endpoint: string | undefined }> {
  const res = await clients.rds.send(
    new DescribeDBInstancesCommand({ DBInstanceIdentifier: env.rds.instanceId }),
  );
  const db = res.DBInstances?.[0];
  return { status: db?.DBInstanceStatus ?? 'unknown', endpoint: db?.Endpoint?.Address };
}

/** Runtime secret reachability + last-changed (never reads the value). */
export async function secretReachable(clients: AwsClients, env: EnvConfig): Promise<boolean> {
  try {
    await clients.secrets.send(new DescribeSecretCommand({ SecretId: env.secrets.runtimeArn }));
    return true;
  } catch {
    return false;
  }
}

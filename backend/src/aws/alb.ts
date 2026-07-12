/**
 * File: backend/src/aws/alb.ts
 * Purpose: Read-only ALB target-group lookups — currently the health-check
 *   path, which is what the ECS deployment circuit breaker keys off.
 * Consumers: backend/src/commands/doctor.ts
 * Feature: UnitSync deploy control tower — ALB reads.
 */

import { DescribeTargetGroupsCommand } from '@aws-sdk/client-elastic-load-balancing-v2';
import type { AwsClients } from './clients.js';
import type { EnvConfig } from '../config/environments.js';

/** The configured health-check path of the backend target group. */
export async function targetGroupHealthCheckPath(
  clients: AwsClients,
  env: EnvConfig,
): Promise<string | undefined> {
  const res = await clients.elb.send(
    new DescribeTargetGroupsCommand({ TargetGroupArns: [env.alb.targetGroupArn] }),
  );
  return res.TargetGroups?.[0]?.HealthCheckPath;
}

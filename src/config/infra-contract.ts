/**
 * File: src/config/infra-contract.ts
 * Purpose: Executable contract between Terraform's flat staging outputs and
 *   UCT's committed environment registry.
 * Consumers: scripts/check-infra-contract.mjs; exercised by the infra-contract suite.
 * Feature: Release-time infrastructure drift gate.
 */

import { frontendApp, type EnvConfig } from './environments.js';

export interface InfraContractEntry {
  readonly stack: string;
  readonly output: string;
  readonly expected: string;
}

export interface InfraContractDrift extends InfraContractEntry {
  readonly actual?: string;
}

export type FlatInfraOutputs = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** Parse `dump-staging-outputs.sh --flat` without interpreting resource values. */
export function parseFlatInfraOutputs(text: string): FlatInfraOutputs {
  const stacks = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;

  for (const line of text.split(/\r?\n/)) {
    const header = /^# (envs\/(?:shared|staging)\/[^ ]+) \([^)]+\)$/.exec(line);
    if (header?.[1]) {
      current = new Map<string, string>();
      stacks.set(header[1], current);
      continue;
    }
    if (!current || line === '' || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator > 0) current.set(line.slice(0, separator), line.slice(separator + 1));
  }

  return stacks;
}

/** Every Terraform output currently consumed by UCT's staging registry. */
export function stagingInfraContract(
  env: EnvConfig,
  artifactsBucket: string,
): readonly InfraContractEntry[] {
  const cac = frontendApp(env, 'cac');
  const platform = frontendApp(env, 'platform');
  if (!cac || !platform) throw new Error('Staging infra contract requires CAC and Platform config');

  const entry = (stack: string, output: string, expected: string): InfraContractEntry => ({
    stack,
    output,
    expected,
  });

  return [
    entry('envs/shared/artifacts', 'bucket_name', artifactsBucket),
    entry(
      'envs/shared/registry',
      'repository_url',
      `${env.ecr.registry}/${env.ecr.backendRepo}`,
    ),
    entry(
      'envs/shared/registry',
      'migrate_repository_url',
      `${env.ecr.registry}/${env.ecr.migrateRepo}`,
    ),
    entry('envs/staging/app-config', 'runtime_secret_arn', env.secrets.runtimeArn),
    entry(
      'envs/staging/app-config',
      'runtime_secret_keys',
      JSON.stringify(env.secrets.runtimeKeys),
    ),
    entry('envs/staging/app-config', 'database_url_secret_arn', env.secrets.databaseUrlArn),
    entry(
      'envs/staging/app-config',
      'config_parameter_names',
      JSON.stringify({ WHATSAPP_PUBLIC_PHONE_E164: env.parameters.whatsappPublicPhoneE164 }),
    ),
    entry('envs/staging/backend-service', 'ecs_cluster_name', env.ecs.cluster),
    entry('envs/staging/backend-service', 'ecs_service_name', env.ecs.service),
    entry('envs/staging/backend-service', 'backend_task_family', env.ecs.backendTaskFamily),
    entry('envs/staging/backend-service', 'flyway_task_family', env.ecs.flywayTaskFamily),
    entry('envs/staging/backend-service', 'ecs_execution_role_arn', env.ecs.executionRoleArn),
    entry('envs/staging/backend-service', 'ecs_task_role_arn', env.ecs.taskRoleArn),
    entry('envs/staging/backend-service', 'backend_log_group_arn', env.logs.backendGroupArn),
    entry('envs/staging/backend-service', 'flyway_log_group_arn', env.logs.flywayGroupArn),
    entry('envs/staging/backend-service', 'task_cpu', env.ecs.taskCpu),
    entry('envs/staging/backend-service', 'task_memory', env.ecs.taskMemory),
    entry(
      'envs/staging/backend-service',
      'container_port',
      String(env.ecs.containerPort),
    ),
    entry(
      'envs/staging/backend-service',
      'assign_public_ip',
      String(env.network.assignPublicIp === 'ENABLED'),
    ),
    entry('envs/staging/cache', 'redis_endpoint', env.redis.endpoint),
    entry('envs/staging/cache', 'redis_port', String(env.redis.port)),
    entry('envs/staging/cache', 'redis_auth_token_secret_arn', env.secrets.redisAuthTokenArn),
    entry('envs/staging/frontend-cac', 'bucket_name', cac.bucket),
    entry('envs/staging/frontend-cac', 'distribution_id', cac.distributionId),
    entry('envs/staging/frontend-platform', 'bucket_name', platform.bucket),
    entry('envs/staging/frontend-platform', 'distribution_id', platform.distributionId),
    entry('envs/staging/ingress', 'target_group_arn', env.alb.targetGroupArn),
    entry('envs/staging/network', 'backend_subnet_ids', JSON.stringify(env.network.subnets)),
    entry('envs/staging/network', 'backend_sg_id', env.network.securityGroups[0] ?? ''),
    entry('envs/staging/postgres', 'database_endpoint', env.rds.endpoint),
    entry('envs/staging/postgres', 'database_port', String(env.rds.port)),
    entry('envs/staging/postgres', 'database_password_secret_arn', env.rds.passwordSecretArn),
    entry('envs/staging/storage', 'media_bucket_name', env.storage.mediaBucket),
    entry('envs/staging/storage', 'uploads_bucket_name', env.storage.uploadsBucket),
    entry('envs/staging/storage', 'reports_bucket_name', env.storage.reportsBucket),
  ];
}

export function findInfraContractDrift(
  outputs: FlatInfraOutputs,
  contract: readonly InfraContractEntry[],
): InfraContractDrift[] {
  return contract.flatMap((entry) => {
    const actual = outputs.get(entry.stack)?.get(entry.output);
    return actual === entry.expected ? [] : [{ ...entry, ...(actual === undefined ? {} : { actual }) }];
  });
}

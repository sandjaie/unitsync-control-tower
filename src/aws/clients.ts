/**
 * File: src/aws/clients.ts
 * Purpose: AWS SDK v3 client factory. Every client is pinned to the target
 *   environment's named profile + region — NEVER the default profile (matches
 *   the infra convention). Also asserts the resolved STS account matches the
 *   env's expected account before any write, so a mis-set profile can't deploy
 *   to the wrong account.
 * Consumers: every aws/* module + command.
 * Feature: UnitSync deploy control tower — SDK client factory + account guard.
 */

import { ECSClient } from '@aws-sdk/client-ecs';
import { ECRClient } from '@aws-sdk/client-ecr';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { RDSClient } from '@aws-sdk/client-rds';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { EnvConfig } from '../config/environments.js';

/** A bundle of profile-pinned SDK clients for one environment. */
export interface AwsClients {
  readonly ecs: ECSClient;
  readonly ecr: ECRClient;
  readonly logs: CloudWatchLogsClient;
  readonly rds: RDSClient;
  readonly secrets: SecretsManagerClient;
  readonly sts: STSClient;
}

/** Build all SDK clients for an environment, pinned to its profile + region. */
export function makeClients(env: EnvConfig): AwsClients {
  // fromNodeProviderChain with an explicit profile resolves SSO / shared-config
  // credentials for exactly that profile — never the ambient default.
  const credentials = fromNodeProviderChain({ profile: env.profile });
  const base = { region: env.region, credentials } as const;
  return {
    ecs: new ECSClient(base),
    ecr: new ECRClient(base),
    logs: new CloudWatchLogsClient(base),
    rds: new RDSClient(base),
    secrets: new SecretsManagerClient(base),
    sts: new STSClient(base),
  };
}

/**
 * Verify the caller is logged in AND lands on the env's expected account.
 * Throws an actionable error otherwise — the guard every write path runs first.
 */
export async function assertAccount(clients: AwsClients, env: EnvConfig): Promise<void> {
  let account: string | undefined;
  try {
    const id = await clients.sts.send(new GetCallerIdentityCommand({}));
    account = id.Account;
  } catch {
    throw new Error(
      `Not logged in to profile '${env.profile}'. Run:\n  aws sso login --profile ${env.profile}`,
    );
  }
  if (account !== env.accountId) {
    throw new Error(
      `Profile '${env.profile}' resolved to account ${account ?? '(none)'}, ` +
        `expected ${env.accountId} for env '${env.key}'. Check your profile config.`,
    );
  }
}

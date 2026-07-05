/**
 * File: src/aws/clients.ts
 * Purpose: AWS SDK v3 client factory. Every client is pinned to the target
 *   environment's named profile + region — NEVER the default provider chain
 *   (matches the infra convention). fromIni resolves SSO/shared-config
 *   credentials for exactly that profile and FAILS if the profile is missing,
 *   instead of falling through to ambient env/instance credentials. Also
 *   asserts the resolved STS account matches the env's expected account before
 *   any write, so a mis-set profile can't deploy to the wrong account.
 * Consumers: (many) — every aws/* wrapper, every command module, index.ts.
 * Feature: UnitSync deploy control tower — SDK client factory + account guard.
 */

import { ECSClient } from '@aws-sdk/client-ecs';
import { ECRClient } from '@aws-sdk/client-ecr';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { RDSClient } from '@aws-sdk/client-rds';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { S3Client } from '@aws-sdk/client-s3';
import { CloudFrontClient } from '@aws-sdk/client-cloudfront';
import { fromIni } from '@aws-sdk/credential-providers';
import type { EnvConfig } from '../config/environments.js';

/** A bundle of profile-pinned SDK clients for one environment. */
export interface AwsClients {
  readonly ecs: ECSClient;
  readonly ecr: ECRClient;
  readonly logs: CloudWatchLogsClient;
  readonly elb: ElasticLoadBalancingV2Client;
  readonly rds: RDSClient;
  readonly secrets: SecretsManagerClient;
  readonly sts: STSClient;
  readonly s3: S3Client;
  readonly cloudfront: CloudFrontClient;
}

/** Build all SDK clients for an environment, pinned to its profile + region. */
export function makeClients(env: EnvConfig): AwsClients {
  // fromIni resolves SSO / shared-config credentials for exactly this profile.
  // Unlike the default provider chain with a profile hint, a missing or broken
  // profile FAILS here instead of silently falling through to env vars, the
  // container/instance metadata service, or any other ambient identity.
  const credentials = fromIni({ profile: env.profile });
  const base = { region: env.region, credentials } as const;
  return {
    ecs: new ECSClient(base),
    ecr: new ECRClient(base),
    logs: new CloudWatchLogsClient(base),
    elb: new ElasticLoadBalancingV2Client(base),
    rds: new RDSClient(base),
    secrets: new SecretsManagerClient(base),
    sts: new STSClient(base),
    s3: new S3Client(base),
    cloudfront: new CloudFrontClient(base),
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
  } catch (e) {
    // Surface the underlying cause — "profile not found", an expired SSO
    // session, and an STS outage need different operator responses.
    throw new Error(
      `Could not resolve credentials for profile '${env.profile}': ${(e as Error).message}\n` +
        `If the SSO session expired, run:\n  aws sso login --profile ${env.profile}`,
      { cause: e },
    );
  }
  if (account !== env.accountId) {
    throw new Error(
      `Profile '${env.profile}' resolved to account ${account ?? '(none)'}, ` +
        `expected ${env.accountId} for env '${env.key}'. Check your profile config.`,
    );
  }
}

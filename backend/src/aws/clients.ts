/**
 * File: backend/src/aws/clients.ts
 * Purpose: AWS SDK v3 client factory. Every client is pinned to the target
 *   environment's named profile + region — NEVER the default provider chain
 *   (matches the infra convention). fromIni resolves SSO/shared-config
 *   credentials for exactly that profile and FAILS if the profile is missing,
 *   instead of falling through to ambient env/instance credentials. Also
 *   asserts the resolved STS account matches the env's expected account before
 *   any write, so a mis-set profile can't deploy to the wrong account.
 * Consumers: backend/src/aws/alb.ts, backend/src/aws/artifacts.ts, backend/src/aws/cloudfront.ts, backend/src/aws/ecr.ts, backend/src/aws/ecs.ts, backend/src/aws/logs.ts, backend/src/aws/s3.ts, backend/src/aws/status.ts, backend/src/build/frontend-artifact.ts, backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts, backend/src/commands/deploy-orchestration.ts, backend/src/commands/deploy-stages.ts, backend/src/commands/deploy.ts, backend/src/commands/doctor.ts, backend/src/commands/migration-safety.ts, backend/src/commands/status.ts, backend/src/control-tower.ts, cli/src/commands/deploy-orchestration.ts, cli/src/commands/doctor.ts, cli/src/commands/dry-run.ts, cli/src/commands/logs.ts, cli/src/commands/prune.ts, cli/src/commands/rollback.ts, cli/src/commands/run-action-handlers.ts, cli/src/commands/status.ts, cli/src/index.ts, cli/src/ui/dashboard/Dashboard.tsx, cli/src/ui/dashboard/use-dashboard-poll.ts, cli/src/ui/shell/Shell.tsx, cli/src/ui/shell/dispatch-resolved-action.ts, cli/src/ui/shell/run-build-leaf.ts, cli/src/ui/shell/run-deploy-from-artifact.ts, cli/src/ui/shell/run-deploy-or-migrate.ts
 * Feature: UnitSync deploy control tower — SDK client factory + account guard.
 */

import { ECSClient } from '@aws-sdk/client-ecs';
import { ECRClient } from '@aws-sdk/client-ecr';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { RDSClient } from '@aws-sdk/client-rds';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SSMClient } from '@aws-sdk/client-ssm';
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
  readonly ssm: SSMClient;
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
  // Bound every request: AWS SDK v3 has NO default request timeout, so a single
  // stuck socket (half-open connection, SSO-refresh race, proxy hiccup) makes a
  // call hang FOREVER with no error and no retry — observed as `uct` sitting on
  // "Preflight …" indefinitely. connectionTimeout fails a stalled TCP connect
  // fast; requestTimeout caps a stalled in-flight request; maxAttempts then
  // retries on a fresh socket. Generous enough not to trip real slow calls
  // (image pushes go through docker, not the SDK).
  const bounds = {
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 60_000 },
    maxAttempts: 3,
  } as const;
  // The SAME bounds must cover credential resolution: fromIni spins up its own
  // inner STS/SSO clients to refresh SSO/AssumeRole creds, and those do NOT
  // inherit the service client's config — an unbounded SSO refresh is the most
  // likely cause of the "Preflight …" hang. clientConfig is passed to that
  // inner client (region/profile are inherited, so only the bounds go here).
  const credentials = fromIni({ profile: env.profile, clientConfig: bounds });
  const base = { region: env.region, credentials, ...bounds } as const;
  return {
    ecs: new ECSClient(base),
    ecr: new ECRClient(base),
    logs: new CloudWatchLogsClient(base),
    elb: new ElasticLoadBalancingV2Client(base),
    rds: new RDSClient(base),
    secrets: new SecretsManagerClient(base),
    ssm: new SSMClient(base),
    sts: new STSClient(base),
    s3: new S3Client(base),
    cloudfront: new CloudFrontClient(base),
  };
}

/** True when `e` (or anything in its `cause` chain) is an expired/absent SSO
 * session — the one credential failure that `aws sso login` fixes. Matches the
 * AWS SDK token-provider signature: `TokenProviderError` by name first (stable
 * across the SDK), an expired-token message regex second. Verified against
 * @aws-sdk/token-providers (the expiry throw is 'Token is expired.'); a
 * profile-not-found/config error is a different name and must NOT match, or the
 * prompt would misdirect. fromIni wraps the provider error, so we walk `cause`. */
export function isSsoExpired(e: unknown): boolean {
  const RE = /token is expired|sso[- ]?session|expiredtoken/i;
  // Bounded walk with a visited-set: a cyclic `cause` chain (a.cause === a, or
  // any loop) would otherwise spin forever. AWS SDK errors don't produce cycles,
  // but never trust an error's shape enough to loop on it unbounded.
  const seen = new Set<unknown>();
  for (let cur: unknown = e; cur instanceof Error && !seen.has(cur); cur = cur.cause) {
    if (cur.name === 'TokenProviderError' || RE.test(cur.message)) return true;
    seen.add(cur);
  }
  return false;
}

/** Error thrown by assertAccount when the SSO session is expired — tagged so the
 * interactive layer can offer to run `aws sso login` (and only then). */
export class SsoExpiredError extends Error {
  readonly code = 'SSO_EXPIRED' as const;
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
    // An expired SSO session is the ONE case `aws sso login` fixes — tag it so
    // the interactive layer can offer to run it, and show the login hint ONLY
    // then. Every other credential failure (profile-not-found, STS outage)
    // gets the raw cause WITHOUT the misleading login line.
    if (isSsoExpired(e)) {
      throw new SsoExpiredError(
        `SSO session for profile '${env.profile}' is expired or missing. Run:\n` +
          `  aws sso login --profile ${env.profile}`,
        { cause: e },
      );
    }
    throw new Error(
      `Could not resolve credentials for profile '${env.profile}': ${(e as Error).message}`,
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

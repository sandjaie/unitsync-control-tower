/**
 * File: src/aws/ecr.ts
 * Purpose: ECR helpers — obtain a docker-login password for the cross-account
 *   shared registry, and look up tags attached to an immutable digest (used by
 *   the migration-safety preflight to recover the live backend commit).
 *   Deploy refs come from buildx metadata, never a tag→digest re-lookup.
 * Consumers: commands/build.ts, commands/doctor.ts, commands/migration-safety.ts,
 *   commands/status.ts (build/docker.ts imports only the EcrLogin type).
 * Feature: UnitSync deploy control tower — ECR auth + tag lookup.
 */

import {
  GetAuthorizationTokenCommand,
  DescribeImagesCommand,
} from '@aws-sdk/client-ecr';
import type { AwsClients } from './clients.js';
import type { EnvConfig } from '../config/environments.js';

export interface EcrLogin {
  readonly username: string;
  readonly password: string;
  readonly registry: string;
}

/**
 * Decoded docker-login credentials for the registry. The ECR authorization
 * token is `base64(user:password)`; the shared registry lives in a different
 * account, but GetAuthorizationToken via the app-deploy role returns a token
 * valid for pushing to the repos that role is allowed.
 */
export async function ecrLogin(clients: AwsClients, env: EnvConfig): Promise<EcrLogin> {
  const res = await clients.ecr.send(new GetAuthorizationTokenCommand({}));
  const token = res.authorizationData?.[0]?.authorizationToken;
  if (!token) throw new Error('ECR GetAuthorizationToken returned no token');
  const decoded = Buffer.from(token, 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep === -1) {
    throw new Error('ECR authorization token was malformed (no user:password separator)');
  }
  return {
    username: decoded.slice(0, sep),
    password: decoded.slice(sep + 1),
    registry: env.ecr.registry,
  };
}

// NOTE: a tag→digest re-lookup helper (`imageDigest`) used to live here. It was
// deliberately DELETED: deploy refs must come from the digest buildx just
// pushed (`--metadata-file`), never a mutable-tag re-lookup (UCT-3). Do not
// reintroduce that pattern on any deploy path.

/** Return tags currently attached to an immutable image digest. */
export async function imageTagsForDigest(
  clients: AwsClients,
  env: EnvConfig,
  repository: string,
  digest: string,
): Promise<string[]> {
  const res = await clients.ecr.send(
    new DescribeImagesCommand({
      registryId: env.ecr.registryAccountId,
      repositoryName: repository,
      imageIds: [{ imageDigest: digest }],
    }),
  );
  return res.imageDetails?.[0]?.imageTags ?? [];
}

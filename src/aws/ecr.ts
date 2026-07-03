/**
 * File: src/aws/ecr.ts
 * Purpose: ECR helpers — obtain a docker-login password for the cross-account
 *   shared registry, and resolve an image's immutable digest after a push.
 * Consumers: build/docker.ts, commands/build.ts, commands/deploy.ts.
 * Feature: UnitSync deploy control tower — ECR auth + digest resolution.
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
  return {
    username: decoded.slice(0, sep),
    password: decoded.slice(sep + 1),
    registry: env.ecr.registry,
  };
}

/**
 * Resolve the immutable digest (sha256:…) of an image pushed under a tag.
 * The repos are CROSS-ACCOUNT (shared account), so `registryId` MUST be the
 * repo-owning account — without it DescribeImages queries the caller's own
 * (staging) registry, where the repo does not exist, and fails.
 */
export async function imageDigest(
  clients: AwsClients,
  env: EnvConfig,
  repository: string,
  tag: string,
): Promise<string> {
  const res = await clients.ecr.send(
    new DescribeImagesCommand({
      registryId: env.ecr.registryAccountId,
      repositoryName: repository,
      imageIds: [{ imageTag: tag }],
    }),
  );
  const digest = res.imageDetails?.[0]?.imageDigest;
  if (!digest) throw new Error(`No digest for ${repository}:${tag} in registry ${env.ecr.registryAccountId}`);
  return digest;
}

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

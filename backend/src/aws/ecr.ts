/**
 * File: backend/src/aws/ecr.ts
 * Purpose: ECR helpers — obtain a docker-login password for the cross-account
 *   shared registry, and look up immutable image tags and digests.
 *   Inline build+deploy refs come from buildx metadata; published-catalog
 *   deploys deliberately resolve immutable tags to digests.
 * Consumers: backend/src/build/docker.ts, backend/src/commands/build.ts, backend/src/commands/doctor.ts, backend/src/commands/status.ts, backend/src/control-tower.ts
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

export interface PublishedBuildVersion {
  readonly version: string;
  readonly backendDigest: string;
  readonly migrateDigest: string;
  readonly pushedAt?: string;
}

const BUILD_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function isBuildVersionTag(tag: string): boolean {
  return BUILD_VERSION.test(tag);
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

// NOTE: the old generic tag→digest helper (`imageDigest`) was deleted. Inline
// build+deploy refs must come from the digest buildx just pushed
// (`--metadata-file`), never a tag re-lookup (UCT-3). Published-catalog deploys
// resolve known immutable tags through the narrower helpers below.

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

/** Whether an exact image tag already exists. Re-publishing a UnitSync build
 * version is forbidden even though the repository allows mutable tags. */
export async function imageTagExists(
  clients: AwsClients,
  env: EnvConfig,
  repository: string,
  tag: string,
): Promise<boolean> {
  return (await imageDigestForTag(clients, env, repository, tag)) !== null;
}

/** Resolve an existing identity tag to its immutable digest for a one-sided
 * publish repair. Never use this to deploy a freshly-built image. */
export async function imageDigestForTag(
  clients: AwsClients,
  env: EnvConfig,
  repository: string,
  tag: string,
): Promise<string | null> {
  try {
    const result = await clients.ecr.send(
      new DescribeImagesCommand({
        registryId: env.ecr.registryAccountId,
        repositoryName: repository,
        imageIds: [{ imageTag: tag }],
      }),
    );
    const digest = result.imageDetails?.[0]?.imageDigest;
    if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
      throw new Error(`ECR returned no valid digest for ${repository}:${tag}.`);
    }
    return digest;
  } catch (error) {
    const code = (error as { name?: string }).name;
    if (code === 'ImageNotFoundException') return null;
    throw error;
  }
}

/** Normalize any ECR tag/float to the one canonical UnitSync build version
 * attached to its digest. Image tag order is unspecified, so ambiguity is a
 * hard failure rather than an accidental deploy of the first tag returned. */
export async function resolveBuildVersion(
  clients: AwsClients,
  env: EnvConfig,
  repository: string,
  ref: string,
): Promise<{ version: string; digest: string }> {
  const digest = await imageDigestForTag(clients, env, repository, ref);
  if (!digest) throw new Error(`No image exists for ${repository}:${ref}.`);
  const versions = (await imageTagsForDigest(clients, env, repository, digest)).filter(isBuildVersionTag);
  if (versions.length !== 1) {
    throw new Error(
      `Expected exactly one canonical build version on ${repository}@${digest}; found ${versions.join(', ') || '(none)'}.`,
    );
  }
  return { version: versions[0] as string, digest };
}

/** Resolve the exact backend version selected by the operator and its Flyway
 * image. Backend is the release source of truth; Flyway may legitimately reuse
 * one digest across several version tags when its build context is unchanged. */
export async function resolvePublishedBuildPair(
  clients: AwsClients,
  env: EnvConfig,
  version: string,
  migrateTag: string,
): Promise<PublishedBuildVersion> {
  if (!isBuildVersionTag(version)) throw new Error(`Unsupported backend build version ${version}.`);
  const backendDigest = await imageDigestForTag(clients, env, env.ecr.backendRepo, version);
  const migrateDigest =
    await imageDigestForTag(clients, env, env.ecr.migrateRepo, migrateTag) ??
    (migrateTag === version ? null : await imageDigestForTag(clients, env, env.ecr.migrateRepo, version));
  if (!backendDigest) throw new Error(`Backend build ${version} no longer exists in ECR.`);
  if (!migrateDigest) throw new Error(`Backend build ${version} has no corresponding Flyway image (${migrateTag}) in ECR.`);
  return { version, backendDigest, migrateDigest };
}

/** List versions that exist as a complete backend + Flyway image pair. */
export async function listPublishedBuildVersions(
  clients: AwsClients,
  env: EnvConfig,
  migrateTagsForVersions: (versions: readonly string[]) => Promise<ReadonlyMap<string, string>>,
  limit: number | null = 10,
): Promise<PublishedBuildVersion[]> {
  const [backend, migrate] = await Promise.all([
    taggedBuildImages(clients, env, env.ecr.backendRepo),
    taggedImages(clients, env, env.ecr.migrateRepo),
  ]);
  const migrateTags = await migrateTagsForVersions([...backend.keys()]);
  const builds: PublishedBuildVersion[] = [];
  for (const [version, backendImage] of backend) {
    const migrateImage = migrate.get(migrateTags.get(version) ?? '') ?? migrate.get(version);
    if (!migrateImage) {
      console.warn(`Backend build ${version} has no corresponding Flyway image in ECR; omitting it from the deploy catalog.`);
      continue;
    }
    builds.push({
      version,
      backendDigest: backendImage.digest,
      migrateDigest: migrateImage.digest,
      ...(backendImage.pushedAt ? { pushedAt: backendImage.pushedAt } : {}),
    });
  }
  builds
    .sort((a, b) => (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
  return limit === null ? builds : builds.slice(0, limit);
}

async function taggedBuildImages(
  clients: AwsClients,
  env: EnvConfig,
  repository: string,
): Promise<Map<string, { digest: string; pushedAt?: string }>> {
  const all = await taggedImages(clients, env, repository);
  return new Map([...all].filter(([tag]) => isBuildVersionTag(tag)));
}

async function taggedImages(
  clients: AwsClients,
  env: EnvConfig,
  repository: string,
): Promise<Map<string, { digest: string; pushedAt?: string }>> {
  const images = new Map<string, { digest: string; pushedAt?: string }>();
  let nextToken: string | undefined;
  do {
    const response = await clients.ecr.send(
      new DescribeImagesCommand({
        registryId: env.ecr.registryAccountId,
        repositoryName: repository,
        maxResults: 100,
        ...(nextToken ? { nextToken } : {}),
      }),
    );
    for (const detail of response.imageDetails ?? []) {
      const digest = detail.imageDigest;
      if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) continue;
      for (const tag of detail.imageTags ?? []) {
        images.set(tag, { digest, ...(detail.imagePushedAt ? { pushedAt: detail.imagePushedAt.toISOString() } : {}) });
      }
    }
    nextToken = response.nextToken;
  } while (nextToken);
  return images;
}

/**
 * File: src/commands/build.ts
 * Purpose: Build + push selected images to ECR and resolve their immutable
 *   digests. Backend + Flyway are fully wired; frontend targets (cac/platform/
 *   docs) build locally but their DEPLOY is infra-gated (S3/CloudFront) — build
 *   here reports that honestly rather than pretending.
 * Consumers: the build wizard + deploy (which builds before rolling).
 * Feature: UnitSync deploy control tower — build orchestration.
 */

import * as p from '@clack/prompts';
import { execFileSync } from 'node:child_process';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig } from '../config/environments.js';
import { ecrLogin, imageDigest } from '../aws/ecr.js';
import { buildTargets, dockerLogin, buildAndPush, repoRoot, type BackendImage } from '../build/docker.js';

export type BuildTargetKey = BackendImage | 'cac' | 'platform' | 'docs';

export interface BuiltImage {
  readonly target: BackendImage;
  readonly tag: string;
  readonly digest: string;
  /** Immutable deploy ref: registry/repo@sha256:… */
  readonly ref: string;
}

/** Resolve the current git SHA of the app repo (full 40-char). */
export function gitSha(root: string): string {
  const out = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (!/^[0-9a-f]{40}$/.test(out)) throw new Error(`Unexpected git SHA '${out}' in ${root}`);
  return out;
}

/** Build + push the backend/flyway targets that were selected; return refs. */
export async function buildBackendImages(
  clients: AwsClients,
  env: EnvConfig,
  targets: BackendImage[],
  repoOverride?: string,
): Promise<BuiltImage[]> {
  const root = repoRoot(repoOverride);
  const sha = gitSha(root);
  const all = buildTargets(env);

  const login = p.spinner();
  login.start('Authenticating docker to ECR');
  const cred = await ecrLogin(clients, env);
  await dockerLogin(cred, root);
  login.stop('ECR login ✔');

  const built: BuiltImage[] = [];
  for (const key of targets) {
    const target = all[key];
    const s = p.spinner();
    s.start(`Building ${key} (linux/amd64) → ECR`);
    const { tag } = await buildAndPush(target, env, root, sha);
    const digest = await imageDigest(clients, env, target.repo, tag);
    const ref = `${env.ecr.registry}/${target.repo}@${digest}`;
    built.push({ target: key, tag, digest, ref });
    s.stop(`${key} pushed ${tag} (${digest.slice(0, 19)}…) ✔`);
  }
  return built;
}

/** Frontend build is local Vite/Docusaurus; DEPLOY is infra-gated — report it. */
export function frontendDeployBlockedReason(env: EnvConfig): string {
  return (
    `Frontend deploy is not available yet for env '${env.key}':\n` +
    `  • the app-deploy role has no S3/CloudFront permissions (enable_frontend_deploy=false)\n` +
    `  • the platform + docs buckets are not applied\n` +
    `  • CloudFront is gated on an AWS support case\n` +
    `You can BUILD frontends locally, but pushing to S3 + invalidating CloudFront is blocked until infra unblocks it.`
  );
}

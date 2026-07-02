/**
 * File: src/build/docker.ts
 * Purpose: Build + push the backend and Flyway images to ECR. Encodes the two
 *   images' OPPOSITE build contexts (backend = repo root, flyway = backend/),
 *   the mandatory --platform linux/amd64 (Fargate defaults x86_64; an arm64
 *   image = exec format error at task start), and the GIT_SHA build-arg.
 *   Pushes by tag, then the caller resolves the immutable digest to deploy.
 * Consumers: commands/build.ts, commands/deploy.ts.
 * Feature: UnitSync deploy control tower — docker build/push.
 */

import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { EnvConfig } from '../config/environments.js';
import type { EcrLogin } from '../aws/ecr.js';

/** The two backend images this tool builds. */
export type BackendImage = 'backend' | 'flyway';

export interface BuildTarget {
  readonly image: BackendImage;
  readonly repo: string;
  readonly dockerfile: string; // relative to repo root
  readonly context: 'repo-root' | 'backend'; // OPPOSITE contexts — do not swap
}

/** Resolve the app repo root: --repo flag > UNITSYNC_REPO env > sensible default. */
export function repoRoot(override?: string): string {
  const root =
    override ?? process.env.UNITSYNC_REPO ?? `${process.env.HOME ?? ''}/dev/UnitSync`;
  return resolve(root);
}

export function buildTargets(env: EnvConfig): Record<BackendImage, BuildTarget> {
  return {
    backend: {
      image: 'backend',
      repo: env.ecr.backendRepo,
      dockerfile: 'backend/Dockerfile',
      context: 'repo-root',
    },
    flyway: {
      image: 'flyway',
      repo: env.ecr.migrateRepo,
      dockerfile: 'backend/flyway.Dockerfile',
      context: 'backend',
    },
  };
}

/** Run a command, streaming output; reject on non-zero exit. */
function run(cmd: string, args: string[], opts: { cwd: string; input?: string }): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: opts.input ? ['pipe', 'inherit', 'inherit'] : 'inherit' });
    if (opts.input) {
      child.stdin?.write(opts.input);
      child.stdin?.end();
    }
    child.on('error', rej);
    child.on('close', (code) =>
      code === 0 ? res() : rej(new Error(`${cmd} ${args[0]} exited ${code}`)),
    );
  });
}

/** `docker login` to the ECR registry using the token from ecrLogin(). */
export async function dockerLogin(login: EcrLogin, root: string): Promise<void> {
  await run('docker', ['login', '--username', login.username, '--password-stdin', login.registry], {
    cwd: root,
    input: login.password,
  });
}

/**
 * Build ONE image for linux/amd64 and push it under `:develop-<shortSha>`.
 * Returns the tag pushed (the caller resolves its digest for the deploy).
 */
export async function buildAndPush(
  target: BuildTarget,
  env: EnvConfig,
  root: string,
  gitSha: string,
): Promise<{ tag: string }> {
  const shortSha = gitSha.slice(0, 7);
  const tag = `develop-${shortSha}`;
  const ref = `${env.ecr.registry}/${target.repo}:${tag}`;
  const context = target.context === 'repo-root' ? '.' : 'backend';

  const args = [
    'build',
    '--platform', 'linux/amd64',
    '-f', target.dockerfile,
    '-t', ref,
    '--provenance=false', // single-arch manifest so the digest IS the image
    ...(target.image === 'backend' ? ['--build-arg', `GIT_SHA=${gitSha}`] : []),
    '--push',
    context,
  ];
  await run('docker', args, { cwd: root });
  return { tag };
}

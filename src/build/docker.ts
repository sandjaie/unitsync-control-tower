/**
 * File: src/build/docker.ts
 * Purpose: Build + push the backend and Flyway images to ECR. Encodes the two
 *   images' OPPOSITE build contexts (backend = repo root, flyway = backend/),
 *   the mandatory --platform linux/amd64 (Fargate defaults x86_64; an arm64
 *   image = exec format error at task start), and the GIT_SHA build-arg.
 *   Captures the pushed immutable digest from buildx metadata for deploy.
 * Consumers: commands/build.ts, commands/migration-safety.ts,
 *   commands/dry-run.ts, index.ts.
 * Feature: UnitSync deploy control tower — docker build/push.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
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
  const root = override ?? process.env.UNITSYNC_REPO ?? defaultRepoRoot();
  return resolve(root);
}

function defaultRepoRoot(): string {
  const home = process.env.HOME;
  if (!home) {
    throw new Error(
      'Cannot locate the app repo: HOME is unset and neither --repo nor UNITSYNC_REPO was given.',
    );
  }
  return `${home}/dev/unitsync`;
}

/**
 * Verify the resolved directory actually IS the UnitSync app repo before
 * building anything from it. Whatever this path points at gets built, pushed
 * to shared ECR, and (on deploy) rolled to staging — a stale or wrong
 * `UNITSYNC_REPO` must fail here, not deploy the wrong codebase.
 */
export function assertAppRepo(root: string): void {
  const markers = ['backend/Dockerfile', 'backend/flyway.Dockerfile'];
  const missing = markers.filter((marker) => !existsSync(join(root, marker)));
  if (missing.length > 0) {
    throw new Error(
      `'${root}' does not look like the UnitSync app repo (missing ${missing.join(', ')}). ` +
        `Check --repo / UNITSYNC_REPO.`,
    );
  }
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
 * The pushed-tag scheme is `develop-<sha>-<unique>`. The migration-safety
 * preflight recovers the live backend commit by parsing this scheme back out
 * of ECR tags — keep the writer (deployTag) and the parser (deployTagSha)
 * together so they cannot drift apart.
 */
const DEPLOY_TAG = /^develop-([0-9a-f]{7,40})(?:-|$)/;

/** A unique push tag for a build of `gitSha`. */
export function deployTag(gitSha: string): string {
  return `develop-${gitSha.slice(0, 7)}-${uniqueTagSuffix()}`;
}

/** The (short) git sha encoded in a deploy tag, or null if not a deploy tag. */
export function deployTagSha(tag: string): string | null {
  return tag.match(DEPLOY_TAG)?.[1] ?? null;
}

/**
 * The exact buildx argv for one target. Pure — extracted so tests can assert
 * the invariants that only fail at Fargate task start: --platform linux/amd64
 * (arm64 image = exec format error), --provenance=false (multi-manifest would
 * break digest-addressing), GIT_SHA only for the backend image, and the
 * OPPOSITE build contexts.
 */
export function buildxArgs(
  target: BuildTarget,
  ref: string,
  metadataFile: string,
  gitSha: string,
): string[] {
  const context = target.context === 'repo-root' ? '.' : 'backend';
  return [
    'buildx',
    'build',
    '--platform', 'linux/amd64',
    '-f', target.dockerfile,
    '-t', ref,
    '--provenance=false', // single-arch manifest so the digest IS the image
    '--metadata-file', metadataFile,
    ...(target.image === 'backend' ? ['--build-arg', `GIT_SHA=${gitSha}`] : []),
    '--push',
    context,
  ];
}

/**
 * Build ONE image for linux/amd64 and push it under a unique `:develop-*` tag.
 * Returns the tag and immutable digest from buildx's metadata file.
 */
export async function buildAndPush(
  target: BuildTarget,
  env: EnvConfig,
  root: string,
  gitSha: string,
): Promise<{ tag: string; digest: string }> {
  const tag = deployTag(gitSha);
  const ref = `${env.ecr.registry}/${target.repo}:${tag}`;
  const metaDir = await mkdtemp(join(tmpdir(), 'uct-docker-'));
  const metadataFile = join(metaDir, `${target.image}.json`);

  try {
    await run('docker', buildxArgs(target, ref, metadataFile, gitSha), { cwd: root });
    const digest = await readDigest(metadataFile);
    return { tag, digest };
  } finally {
    await rm(metaDir, { recursive: true, force: true });
  }
}

function uniqueTagSuffix(): string {
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17);
  const nonce = Math.random().toString(16).slice(2, 8);
  return `${stamp}-${process.pid}-${nonce}`;
}

async function readDigest(metadataFile: string): Promise<string> {
  const raw = await readFile(metadataFile, 'utf8');
  return digestFromBuildMetadata(raw, metadataFile);
}

export function digestFromBuildMetadata(raw: string, source = 'buildx metadata'): string {
  const metadata = JSON.parse(raw) as Record<string, unknown>;
  const descriptor = metadata['containerimage.descriptor'];
  const descriptorDigest =
    descriptor && typeof descriptor === 'object' && 'digest' in descriptor
      ? (descriptor as { digest?: unknown }).digest
      : undefined;
  const digest = metadata['containerimage.digest'] ?? descriptorDigest;
  if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`Docker buildx metadata did not include an image digest: ${source}`);
  }
  return digest;
}

/**
 * File: src/build/docker.ts
 * Purpose: Build + push the backend and Flyway images to ECR. Encodes the two
 *   images' OPPOSITE build contexts (backend = repo root, flyway = backend/),
 *   the mandatory --platform linux/amd64 (Fargate defaults x86_64; an arm64
 *   image = exec format error at task start), and the backend deployment-identity
 *   build-args (GIT_SHA legacy + UNITSYNC_VERSION/SOURCE_REF/COMMIT_SHA, read by
 *   backend/src/version.ts on /internal/version). Captures the pushed immutable
 *   digest from buildx metadata for deploy.
 * Consumers: commands/build.ts, commands/migration-safety.ts,
 *   commands/dry-run.ts, commands/status.ts, index.ts, aws/ecs.ts,
 *   ui/shell/Shell.tsx, build/frontend-artifact.ts, build/source-ref.ts.
 * Feature: UnitSync deploy control tower — docker build/push.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import type { EnvConfig } from '../config/environments.js';
import type { EcrLogin } from '../aws/ecr.js';
import type { BuildIdentityEnv } from './deployment-env.js';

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

/** Run a command, streaming output; reject on non-zero exit. When `onLine` is
 * given, stdout/stderr are piped (instead of inherited) and each line is
 * forwarded to it — the seam that lets the Ink LogPane capture build output
 * instead of it spilling raw to the terminal. */
function run(
  cmd: string,
  args: string[],
  opts: { cwd: string; input?: string; onLine?: (line: string) => void },
): Promise<void> {
  return new Promise((res, rej) => {
    const stdio = opts.onLine ? 'pipe' : 'inherit';
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      stdio: [opts.input ? 'pipe' : 'inherit', stdio, stdio],
    });
    if (opts.input) {
      child.stdin?.write(opts.input);
      child.stdin?.end();
    }
    if (opts.onLine) {
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream) continue;
        createInterface({ input: stream }).on('line', (line) => opts.onLine?.(line));
      }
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
 * The pushed-tag scheme encodes the ref kind so migration-safety and
 * `uct status` can show what was actually built, not just assume develop:
 *   develop  -> develop-<sha7>-<unique>
 *   release  -> release-<slug>-<sha7>-<unique>
 *   branch/custom -> ref-<slug>-<sha7>-<unique>
 *   local    -> local-<sha7>-<unique>
 * where <unique> is uniqueTagSuffix()'s exact shape: <17-digit timestamp>-
 * <pid digits>-<4-8 hex nonce> — UNCHANGED by this generalization, so tags
 * already pushed to ECR under the pre-existing develop-only scheme keep
 * parsing (a superset generalization, not a breaking rename).
 *
 * A release/branch slug can itself contain dashes and hex-looking runs (e.g.
 * a branch named after a prior commit, `fix/abc1234-20260101-regression`),
 * so a LEFTMOST match of "sha followed by 8+ digits" can misfire on a
 * hex-run + date embedded in the slug rather than the real trailing sha
 * (caught in review: `ref-fix-abc1234-20260101-regression-<realsha>-<unique>`
 * would extract the slug's `abc1234`, not `<realsha>`). Anchoring the WHOLE
 * unique-suffix shape at the end of the string ($) removes the ambiguity:
 * only the true trailing sha is immediately followed by all three suffix
 * segments in sequence.
 */
const DEPLOY_TAG = /-([0-9a-f]{7,40})-[0-9]{8,}-\d+-[0-9a-f]{4,8}$/;

/** What deployTag needs to build a tag: a taggable ref kind plus the sha of
 * the commit actually being built. Distinct from SourceRef because the
 * 'local' SourceRef variant carries a path, not a sha — buildAndPush reads
 * the sha itself (gitSha(root)) and pairs it with the ref kind here. */
export type TaggableRef =
  | { readonly kind: 'develop' }
  | { readonly kind: 'release'; readonly tag: string }
  | { readonly kind: 'branch'; readonly name: string }
  | { readonly kind: 'custom'; readonly value: string }
  | { readonly kind: 'local' };

function slugify(value: string): string {
  return value.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
}

export function tagPrefix(ref: TaggableRef): string {
  switch (ref.kind) {
    case 'develop':
      return 'develop';
    case 'release':
      return `release-${slugify(ref.tag)}`;
    case 'branch':
      return `ref-${slugify(ref.name)}`;
    case 'custom':
      return `ref-${slugify(ref.value)}`;
    case 'local':
      return 'local';
  }
}

/** A unique push tag for a build of `gitSha` from the given ref kind. */
export function deployTag(ref: TaggableRef, gitSha: string): string {
  return `${tagPrefix(ref)}-${gitSha.slice(0, 7)}-${uniqueTagSuffix()}`;
}

/** The (short) git sha encoded in a deploy tag, or null if not a deploy tag. */
export function deployTagSha(tag: string): string | null {
  return tag.match(DEPLOY_TAG)?.[1] ?? null;
}

/**
 * Recover the 7–40-char git sha from a tag the tool may have pushed, covering
 * BOTH the current unique-suffix scheme (via deployTagSha) AND the bare,
 * unambiguous `develop-<sha>` / `local-<sha>` forms an older scheme produced
 * (e.g. a live image tagged `develop-45d504b`). Ambiguous slugged bare forms
 * (`release-<slug>-<sha>`, `ref-<slug>-<sha>`) are NOT parsed here — the
 * slug/sha boundary is undecidable, and a wrong base is worse than scan-all —
 * so they return null and the caller falls back to scanning every migration.
 * Returns null when no sha can be recovered UNAMBIGUOUSLY.
 */
export function shaFromDeployTag(tag: string): string | null {
  const full = deployTagSha(tag);
  if (full) return full;
  return tag.match(/^(?:develop|local)-([0-9a-f]{7,40})$/)?.[1] ?? null;
}

/**
 * Recover a deploy-tag sha directly from a full image ref
 * (`registry[:port]/repo:tag`). The tag is the substring after the LAST colon
 * only when that colon comes after the final `/` — this skips a `registry:port`
 * colon, which precedes the repo path. A digest ref (`…@sha256:…`) has no
 * deploy tag, so it yields null. Returns null when no sha is recoverable.
 */
export function shaFromImageRefTag(imageRef: string): string | null {
  const lastSlash = imageRef.lastIndexOf('/');
  const lastColon = imageRef.lastIndexOf(':');
  if (lastColon <= lastSlash) return null; // no tag after the repo path (or registry:port only)
  const tag = imageRef.slice(lastColon + 1);
  return shaFromDeployTag(tag);
}

/**
 * The exact buildx argv for one target. Pure — extracted so tests can assert
 * the invariants that only fail at Fargate task start: --platform linux/amd64
 * (arm64 image = exec format error), --provenance=false (multi-manifest would
 * break digest-addressing), the deployment-identity build args only for the
 * backend image, and the OPPOSITE build contexts.
 *
 * The backend image bakes GIT_SHA (legacy) plus UNITSYNC_VERSION/SOURCE_REF/
 * COMMIT_SHA — the env-first contract backend/src/version.ts reads to serve its
 * `<surface>@<version>+<slug>.<sha>` identity on /internal/version, matching the
 * frontend footers built from the same SourceRef. The flyway image declares no
 * identity ARGs, so it gets none (an unused --build-arg would only warn).
 */
export function buildxArgs(
  target: BuildTarget,
  ref: string,
  metadataFile: string,
  gitSha: string,
  identity: BuildIdentityEnv,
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
    ...(target.image === 'backend'
      ? [
          '--build-arg', `GIT_SHA=${gitSha}`,
          '--build-arg', `UNITSYNC_VERSION=${identity.UNITSYNC_VERSION}`,
          '--build-arg', `UNITSYNC_SOURCE_REF=${identity.UNITSYNC_SOURCE_REF}`,
          '--build-arg', `UNITSYNC_COMMIT_SHA=${identity.UNITSYNC_COMMIT_SHA}`,
        ]
      : []),
    '--push',
    context,
  ];
}

/**
 * Build ONE image for linux/amd64 and push it under a unique tag encoding the
 * ref kind (see deployTag). Returns the tag and immutable digest from
 * buildx's metadata file.
 */
export async function buildAndPush(
  target: BuildTarget,
  env: EnvConfig,
  root: string,
  gitSha: string,
  taggableRef: TaggableRef,
  identity: BuildIdentityEnv,
  onLine?: (line: string) => void,
): Promise<{ tag: string; digest: string }> {
  const tag = deployTag(taggableRef, gitSha);
  const ref = `${env.ecr.registry}/${target.repo}:${tag}`;
  const metaDir = await mkdtemp(join(tmpdir(), 'uct-docker-'));
  const metadataFile = join(metaDir, `${target.image}.json`);

  try {
    await run('docker', buildxArgs(target, ref, metadataFile, gitSha, identity), {
      cwd: root,
      ...(onLine ? { onLine } : {}),
    });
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

/** Test seam: `run` is pure subprocess plumbing but kept module-private so
 * production callers can't bypass buildAndPush/dockerLogin. Exposed here for
 * node:test only. */
export const runForTest = run;

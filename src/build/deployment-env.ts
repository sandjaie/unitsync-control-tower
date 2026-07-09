/**
 * File: src/build/deployment-env.ts
 * Purpose: Derive the three UNITSYNC_* build env vars (SOURCE_REF, COMMIT_SHA,
 *   VERSION) from a resolved SourceRef, so every image/bundle built from a ref
 *   sees the SAME inputs: the Vite build (which bakes the #963 footer identity),
 *   the S3 index.html stamp, AND the backend Docker image (build-args read by
 *   backend/src/version.ts on /internal/version). In a detached-HEAD worktree
 *   `git rev-parse --abbrev-ref HEAD` reads 'HEAD' → #963 would render
 *   'detached'; feeding the real ref name here keeps the footer/identity correct.
 *   Always returns ALL THREE keys for every kind — a partial set would let the
 *   consumer git-fill the missing field at an ambiguous cwd.
 * Consumers: commands/deploy-frontend.ts, commands/build.ts, build/docker.ts, build/frontend-identity.ts, build/frontend-artifact.ts, tests.
 * Feature: UnitSync deploy control tower — deploy identity (frontend + backend).
 */
import { execFileSync } from 'node:child_process';
import type { SourceRef } from './source-ref.js';
import { cleanGitEnv } from './source-ref.js';

export interface BuildIdentityEnv {
  readonly UNITSYNC_SOURCE_REF: string;
  readonly UNITSYNC_COMMIT_SHA: string;
  readonly UNITSYNC_VERSION: string;
  // Index signature so this is directly assignable to Readonly<Record<string,
  // string>> (the extraEnv param of buildFrontendApp/buildFrontendTargets)
  // without a spread at every call site. The three named keys above are the
  // only ones ever present.
  readonly [key: string]: string;
}

/** Trimmed stdout of `git <args>` in cwd, or '' on any failure (no git, not a
 * repo, no tags). Mirrors #963's git() wrapper so identity degrades to safe
 * fallbacks instead of crashing the deploy. */
function git(args: readonly string[], cwd: string): string {
  try {
    return execFileSync('git', [...args], { cwd, encoding: 'utf8', env: cleanGitEnv() }).trim();
  } catch {
    return '';
  }
}

/** Nearest tag (leading-v intact — #963's versionFrom strips it), '' if none. */
function gitDescribe(cwd: string): string {
  return git(['describe', '--tags', '--abbrev=0'], cwd);
}

/** The three UNITSYNC_* vars for `ref`, computed once and fed to both the build
 * and the stamp. worktreeRoot is the materialized build dir (used for the
 * git-describe fallback on non-release kinds). */
export function sourceRefToBuildEnv(ref: SourceRef, worktreeRoot: string): BuildIdentityEnv {
  switch (ref.kind) {
    case 'develop':
      return { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: gitDescribe(worktreeRoot) };
    case 'branch':
      return { UNITSYNC_SOURCE_REF: ref.name, UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: gitDescribe(worktreeRoot) };
    case 'custom':
      return { UNITSYNC_SOURCE_REF: ref.value, UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: gitDescribe(worktreeRoot) };
    case 'release':
      // Pin VERSION to the tag directly — never fall through to an ambiguous-cwd
      // git describe, so the stamp and footer agree.
      return { UNITSYNC_SOURCE_REF: ref.tag, UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: ref.tag };
    case 'local': {
      // A detached checkout yields the literal 'HEAD' from --abbrev-ref, which
      // #963 maps to 'detached'; treat it (and empty) as 'local' so the stamp's
      // slug matches the footer instead of slugifying 'HEAD' → 'head'.
      const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], ref.path);
      return {
        UNITSYNC_SOURCE_REF: !branch || branch === 'HEAD' ? 'local' : branch,
        UNITSYNC_COMMIT_SHA: git(['rev-parse', 'HEAD'], ref.path),
        UNITSYNC_VERSION: gitDescribe(ref.path),
      };
    }
  }
}

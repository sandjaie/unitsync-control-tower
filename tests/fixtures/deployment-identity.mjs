// TEST FIXTURE — verbatim copy of sandjaie/UnitSync scripts/deployment-identity.mjs
// (introduced by UnitSync PR #963). Lets identity-resolution tests run without
// a full build worktree. Runtime code invokes the REAL script from the
// materialized UnitSync source, so production cannot drift. If the upstream
// script changes, refresh this fixture. See docs/GAP-REGISTER.md UCT-21.
/**
 * File: scripts/deployment-identity.mjs
 * Purpose: Single source of truth for UnitSync's build-time deployment identity.
 *   Reads the repo's git state (tag-derived version, branch, short SHA) and
 *   formats the canonical identity string `<surface>@<version>`.
 *   Monorepo-unified: the version comes from ONE git tag via `git describe`, so
 *   every surface built from the SAME COMMIT reports the same version — no
 *   per-app package.json bumping, no JSON to keep in sync. Non-release versions
 *   include the source slug and short SHA, making them commit-unique.
 * Consumers: community-admin/vite.config.js, platform-admin/vite.config.js
 *   (each injects the result as VITE_DEPLOYMENT_* at build time). Kept shared so
 *   the identity format cannot drift between surfaces.
 * Feature: Deployment identity standard (surface@version+slug.sha).
 */

import { execFileSync } from 'node:child_process';

/** Run a git command at `cwd`, returning trimmed stdout or '' on any failure
 * (no git, not a repo, detached weirdness) — the identity degrades to safe
 * fallbacks rather than breaking the build. */
function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/** Normalize a branch/tag ref to a short, registry-safe slug:
 *   lowercase; `/ _ . space` → `-`; strip other specials; collapse `-`;
 *   trim leading/trailing `-`; hard-cap at 32 chars (no word cherry-picking —
 *   a mechanical rule a build can reproduce). */
export function slugify(ref) {
  const slug = String(ref || '')
    .toLowerCase()
    .replace(/[/_.\s]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32)
    .replace(/-$/, ''); // truncation may leave a trailing hyphen
  return slug || 'unknown';
}

/** Normalize a tag for an OCI-compatible build version. */
export function versionFrom(describeTag) {
  // Strip a leading `v` only when it precedes a digit (so a tag like
  // 'version-2' isn't corrupted), and drop any SemVer build-metadata suffix
  // ('+build.5') that would collide with the identity's own `+` separator.
  const tag = String(describeTag || '')
    .replace(/^v(?=\d)/, '')
    .replace(/\+.*$/, '');
  return tag || 'dev';
}

export function buildVersion(describeLong, slug, shortSha) {
  const match = /^(.*)-(\d+)-g[0-9a-f]+$/.exec(String(describeLong || ''));
  if (!match) return 'dev';
  const core = versionFrom(match[1]);
  if (core === 'dev') return 'dev';
  return Number(match[2]) === 0 ? core : `${core}-${slug}.g${shortSha}`;
}

/** Read the full deployment identity for `surface` from the repo at `cwd`.
 *
 * ENV-FIRST, git-fallback: build environments that lack a `.git` dir (Docker
 * stages copy files, not the repo) supply the pieces via env — `UNITSYNC_VERSION`,
 * `UNITSYNC_SOURCE_REF`, `UNITSYNC_COMMIT_SHA` (or the legacy `GIT_SHA`). Local
 * dev / the `uct` worktree build (which HAS git) fall back to shelling out. */
export function deploymentIdentity(surface, cwd = process.cwd()) {
  const env = process.env;

  // Short SHA: explicit env (7-char), else legacy GIT_SHA build arg, else git.
  const rawSha = env.UNITSYNC_COMMIT_SHA || env.GIT_SHA || git(['rev-parse', 'HEAD'], cwd);
  const shortSha = rawSha ? rawSha.slice(0, 7) : 'unknown';

  // Branch: explicit env (CI/Docker set this — often a detached checkout), else
  // the symbolic ref; 'HEAD'/empty → 'detached'.
  const rawBranch = env.UNITSYNC_SOURCE_REF || git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const branch = !rawBranch || rawBranch === 'HEAD' ? 'detached' : rawBranch;

  const sourceSlug = slugify(branch);

  const version = env.UNITSYNC_VERSION
    ? versionFrom(env.UNITSYNC_VERSION)
    : buildVersion(git(['describe', '--tags', '--long'], cwd), sourceSlug, shortSha);

  return {
    surface,
    version,
    source: branch,
    sourceSlug,
    commit: shortSha,
    deploymentId: `${surface}@${version === 'dev' && shortSha !== 'unknown' ? `dev.g${shortSha}` : version}`,
  };
}

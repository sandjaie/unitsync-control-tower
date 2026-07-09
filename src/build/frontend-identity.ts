/**
 * File: src/build/frontend-identity.ts
 * Purpose: Compose the S3 index.html deploy stamp `<version>+<slug>.<sha>` using
 *   UnitSync #963's OWN slugify/versionFrom, dynamically imported from the
 *   materialized worktree's scripts/deployment-identity.mjs. Importing (never
 *   reimplementing) #963's format functions guarantees the stamp is byte-for-byte
 *   the footer identity minus the '<surface>@' prefix, so the two cannot drift.
 *   A pre-#963 worktree (no such script) → null: the deploy proceeds unstamped
 *   and status shows 'unknown'.
 * Consumers: commands/deploy-frontend.ts, commands/build.ts, tests.
 * Feature: UnitSync deploy control tower — frontend deploy identity.
 */
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type { BuildIdentityEnv } from './deployment-env.js';

/** #963's pure format exports, imported from the worktree copy of the script.
 * Typed as standalone functions (not methods) — they take no `this`, and the
 * unbound-method lint rule correctly flags destructuring a method type. */
interface IdentityModule {
  slugify: (ref: string) => string;
  versionFrom: (tag: string) => string;
}

/** The stamp body for index.html metadata, or null when the worktree predates
 * #963 (no scripts/deployment-identity.mjs) or the import otherwise fails —
 * best-effort: an unstamped deploy is fine, a crashed deploy is not. */
export async function frontendStampBody(env: BuildIdentityEnv, worktreeRoot: string): Promise<string | null> {
  try {
    const scriptUrl = pathToFileURL(join(worktreeRoot, 'scripts', 'deployment-identity.mjs')).href;
    const { slugify, versionFrom } = (await import(scriptUrl)) as IdentityModule;
    const version = versionFrom(env.UNITSYNC_VERSION);
    // Mirror #963's branch normalization BEFORE slugify (deploymentIdentity:
    // `!rawBranch || rawBranch === 'HEAD' ? 'detached' : rawBranch`) so an empty
    // or literal-'HEAD' ref (e.g. `--ref HEAD`, a detached worktree) slugs to
    // 'detached' on both sides instead of the stamp producing 'head'/''.
    const ref = env.UNITSYNC_SOURCE_REF;
    const branch = !ref || ref === 'HEAD' ? 'detached' : ref;
    const slug = slugify(branch);
    // Mirror #963's empty-SHA sentinel EXACTLY (deploymentIdentity: `rawSha ?
    // rawSha.slice(0,7) : 'unknown'`) so the stamp equals the footer on the
    // local non-git path (empty SHA) — otherwise the stamp would be `….` (bare
    // dot) while the footer is `….unknown`, breaking the stamp==footer invariant.
    const sha = env.UNITSYNC_COMMIT_SHA ? env.UNITSYNC_COMMIT_SHA.slice(0, 7) : 'unknown';
    return `${version}+${slug}.${sha}`;
  } catch {
    return null;
  }
}

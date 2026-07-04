/**
 * File: src/build/source-ref.ts
 * Purpose: Managed, read-only mirror clone of unitsync-core — independent of
 *   any local ~/dev/unitsync checkout — used to resolve and materialize a
 *   chosen git ref (develop tip, a develop commit, a release tag, a branch,
 *   or an arbitrary tag/branch/sha) into a reusable worktree for building.
 *   `--repo`/UNITSYNC_REPO bypass this module entirely (SourceRef kind
 *   'local') and never require UNITSYNC_READ_TOKEN.
 * Consumers: ui/wizard.ts (pickSourceRef); later tasks wire it through the
 *   build and deploy commands as well.
 * Feature: UnitSync deploy control tower — source-ref selection.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

export type SourceRef =
  | { readonly kind: 'develop'; readonly sha: string; readonly label: string }
  | { readonly kind: 'release'; readonly tag: string; readonly sha: string; readonly label: string }
  | { readonly kind: 'branch'; readonly name: string; readonly sha: string; readonly label: string }
  | { readonly kind: 'custom'; readonly value: string; readonly sha: string; readonly label: string }
  | { readonly kind: 'local'; readonly path: string };

/** The uct home directory: $UCT_HOME, else $HOME/.uct. */
function uctHome(): string {
  const override = process.env.UCT_HOME;
  if (override) return override;
  const home = homedir();
  if (!home) throw new Error('Cannot locate the uct home directory: HOME is unset and UCT_HOME was not given.');
  return join(home, '.uct');
}

/** Bare mirror clone location for the managed unitsync-core source. */
export function managedClonePath(): string {
  return join(uctHome(), 'unitsync-source.git');
}

/** Worktree location for a resolved sha, reused across builds of the same sha. */
export function worktreePath(sha: string): string {
  return join(uctHome(), 'worktrees', sha);
}

/** The unitsync-core GitHub remote the managed clone tracks. */
export function unitsyncRemoteUrl(): string {
  return 'https://github.com/sandjaie/UnitSync.git';
}

/** The read-only PAT used to fetch the managed clone. */
export function readAccessToken(): string {
  const token = process.env.UNITSYNC_READ_TOKEN;
  if (!token) {
    throw new Error(
      'UNITSYNC_READ_TOKEN is not set. This read-only PAT is required to fetch unitsync-core ' +
        'for --ref selection. Use --repo/UNITSYNC_REPO instead to build a local checkout as-is.',
    );
  }
  return token;
}

/** Authenticated remote URL — token embedded per-invocation, never persisted to git config. */
function authenticatedRemoteUrl(token: string): string {
  const url = unitsyncRemoteUrl();
  return url.replace('https://', `https://x-access-token:${token}@`);
}

/**
 * Clone the managed mirror if absent; fetch (refreshing tags + branches) if
 * present. Never a full re-clone once the bare repo exists on disk.
 */
export async function ensureManagedClone(): Promise<void> {
  const path = managedClonePath();
  const token = readAccessToken();
  const remote = authenticatedRemoteUrl(token);
  if (!existsSync(path)) {
    await execFileAsync('git', ['clone', '--bare', '--mirror', remote, path]);
    return;
  }
  try {
    await execFileAsync('git', ['fetch', remote, '+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*', '--prune'], {
      cwd: path,
    });
  } catch (e) {
    throw new Error(
      `Could not fetch the managed unitsync-core clone at '${path}': ${(e as Error).message}. ` +
        `If this persists, delete '${path}' to force a re-clone.`,
      { cause: e },
    );
  }
}

export interface DevelopCommit {
  readonly sha: string;
  readonly subject: string;
  readonly relativeDate: string;
}

export interface RefCatalog {
  readonly developCommits: DevelopCommit[];
  readonly releaseTags: string[];
  readonly branches: string[];
}

export type SourceRefRequest =
  | { readonly kind: 'develop' }
  | { readonly kind: 'develop-commit'; readonly sha: string }
  | { readonly kind: 'release'; readonly tag: string }
  | { readonly kind: 'branch'; readonly name: string }
  | { readonly kind: 'custom'; readonly value: string }
  | { readonly kind: 'local'; readonly path: string };

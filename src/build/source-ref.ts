/**
 * File: src/build/source-ref.ts
 * Purpose: Managed, read-only mirror clone of unitsync-core — independent of
 *   any local ~/dev/unitsync checkout — used to resolve and materialize a
 *   chosen git ref (develop tip, a develop commit, a release tag, a branch,
 *   or an arbitrary tag/branch/sha) into a reusable worktree for building.
 *   `--repo`/UNITSYNC_REPO bypass this module entirely (SourceRef kind
 *   'local') and never require UNITSYNC_READ_TOKEN.
 * Consumers: ui/wizard.ts (pickSourceRef), commands/build.ts,
 *   commands/dry-run.ts, commands/migration-safety.ts, index.ts.
 * Feature: UnitSync deploy control tower — source-ref selection.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

/**
 * process.env with every GIT_* override stripped. A caller that invokes uct
 * from inside another git operation (a hook, an alias, pre-commit's own
 * stash-based unstaged-file isolation) can have GIT_DIR/GIT_INDEX_FILE/
 * GIT_WORK_TREE set for ITS repo; inherited into our git subprocesses, those
 * silently redirect operations meant for the managed clone or a worktree at
 * an unrelated .git, producing baffling "index file open failed" errors.
 */
function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') && key !== 'GIT_TERMINAL_PROMPT') delete env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0'; // never hang waiting for interactive auth
  return env;
}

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
    await execFileAsync('git', ['clone', '--bare', '--mirror', remote, path], { env: cleanGitEnv() });
    return;
  }
  try {
    await execFileAsync('git', ['fetch', remote, '+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*', '--prune'], {
      cwd: path,
      env: cleanGitEnv(),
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

const SEMVER_TAG = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Highest semver `vX.Y.Z[-pre]` tag, or null if none match. Non-semver tags
 * are ignored rather than erroring — a repo may mix tagging schemes. */
export function latestReleaseTag(tags: readonly string[]): string | null {
  const parsed = tags
    .map((tag) => ({ tag, match: tag.match(SEMVER_TAG) }))
    .filter((entry): entry is { tag: string; match: RegExpMatchArray } => entry.match !== null);
  if (parsed.length === 0) return null;
  parsed.sort((a, b) => {
    for (let i = 1; i <= 3; i++) {
      const diff = Number(b.match[i]) - Number(a.match[i]);
      if (diff !== 0) return diff;
    }
    // A pre-release (has group 4) ranks BELOW its plain release, but here we
    // only compare same-version tags; ranking within pre-releases is
    // lexicographic, which is good enough for this operator tool.
    const aPre = a.match[4] ?? '';
    const bPre = b.match[4] ?? '';
    if (aPre === bPre) return 0;
    if (aPre === '') return -1;
    if (bPre === '') return 1;
    return aPre < bPre ? 1 : -1;
  });
  return parsed[0]?.tag ?? null;
}

async function git(clonePath: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: clonePath, encoding: 'utf8', env: cleanGitEnv() });
  return stdout.trim();
}

/** List the develop commits, release tags, and branches available in the
 * managed clone, newest-first, bounded to keep the interactive picker short. */
export async function listRefs(
  clonePath: string,
  opts: { developLimit?: number; releaseLimit?: number } = {},
): Promise<RefCatalog> {
  const developLimit = opts.developLimit ?? 5;
  const releaseLimit = opts.releaseLimit ?? 5;

  const log = await git(clonePath, [
    'log',
    'develop',
    `-n`,
    String(developLimit),
    '--date=relative',
    '--format=%H%x1f%s%x1f%ad',
  ]);
  const developCommits: DevelopCommit[] = log
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, subject, relativeDate] = line.split('\x1f');
      return { sha: sha ?? '', subject: subject ?? '', relativeDate: relativeDate ?? '' };
    });

  // --sort=-v:refname ranks by parsed version, not commit/tag timestamps —
  // creatordate ties (tags made within the same second, as in fast test runs
  // or scripted releases) would otherwise sort unpredictably.
  const allTags = (await git(clonePath, ['tag', '--sort=-v:refname'])).split('\n').filter(Boolean);
  const releaseTags = allTags.filter((tag) => SEMVER_TAG.test(tag)).slice(0, releaseLimit);

  const branchOut = await git(clonePath, ['branch', '--format=%(refname:short)']);
  const branches = branchOut
    .split('\n')
    .filter(Boolean)
    .filter((name) => name !== 'develop');

  return { developCommits, releaseTags, branches };
}

/** Resolve any tag/branch/sha to a full 40-char commit sha. Throws with the
 * available tags/branches listed so a typo is immediately actionable. */
export async function resolveRef(clonePath: string, value: string): Promise<string> {
  try {
    return await git(clonePath, ['rev-parse', '--verify', `${value}^{commit}`]);
  } catch {
    const catalog = await listRefs(clonePath, { developLimit: 1, releaseLimit: 20 });
    throw new Error(
      `'${value}' is not a known unitsync-core ref. ` +
        `Known release tags: ${catalog.releaseTags.join(', ') || '(none)'}. ` +
        `Known branches: ${catalog.branches.join(', ') || '(none)'}.`,
    );
  }
}

/** The single entry point every build/deploy path calls to turn an operator's
 * choice into a resolved SourceRef. Only 'local' skips the managed clone. */
export async function resolveSourceRef(request: SourceRefRequest): Promise<SourceRef> {
  if (request.kind === 'local') return { kind: 'local', path: request.path };

  await ensureManagedClone();
  const clonePath = managedClonePath();

  switch (request.kind) {
    case 'develop': {
      const sha = await resolveRef(clonePath, 'develop');
      return { kind: 'develop', sha, label: 'develop (tip)' };
    }
    case 'develop-commit': {
      const sha = await resolveRef(clonePath, request.sha);
      return { kind: 'develop', sha, label: `develop @ ${sha.slice(0, 7)}` };
    }
    case 'release': {
      let tag = request.tag;
      if (tag === 'latest') {
        const catalog = await listRefs(clonePath, { developLimit: 1, releaseLimit: 1 });
        const latest = latestReleaseTag(catalog.releaseTags);
        if (!latest) throw new Error('No semver release tags (vX.Y.Z) found in unitsync-core.');
        tag = latest;
      }
      const sha = await resolveRef(clonePath, tag);
      return { kind: 'release', tag, sha, label: tag };
    }
    case 'branch': {
      const sha = await resolveRef(clonePath, request.name);
      return { kind: 'branch', name: request.name, sha, label: request.name };
    }
    case 'custom': {
      const sha = await resolveRef(clonePath, request.value);
      return { kind: 'custom', value: request.value, sha, label: request.value };
    }
  }
}

/** Materialize a resolved SourceRef into a directory to build from. 'local'
 * returns its path unchanged; every other kind gets a reused worktree. */
export async function materializeSourceRef(ref: SourceRef): Promise<string> {
  return materializeSourceRefFrom(managedClonePath(), ref);
}

/** Test seam: same logic as materializeSourceRef but takes an explicit clone
 * path, so tests can point at a fixture clone instead of the real managed one. */
export async function materializeSourceRefFrom(clonePath: string, ref: SourceRef): Promise<string> {
  if (ref.kind === 'local') return ref.path;
  const dir = worktreePath(ref.sha);
  if (existsSync(dir)) return dir;
  await execFileAsync('git', ['worktree', 'add', '--detach', dir, ref.sha], { cwd: clonePath, env: cleanGitEnv() });
  return dir;
}

/** Human-readable label for logs/audit — every SourceRef already carries one
 * except 'local', which has a path instead. */
export function sourceRefLabel(ref: SourceRef): string {
  return ref.kind === 'local' ? `local:${ref.path}` : ref.label;
}

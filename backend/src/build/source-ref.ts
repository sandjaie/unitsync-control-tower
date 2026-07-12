/**
 * File: backend/src/build/source-ref.ts
 * Purpose: Managed, read-only mirror clone of unitsync-core — independent of
 *   any local ~/dev/unitsync checkout — used to resolve and materialize a
 *   chosen git ref (develop tip, a develop commit, a release tag, a branch,
 *   or an arbitrary tag/branch/sha) into a reusable worktree for building.
 *   `--repo`/UNITSYNC_REPO bypass this module entirely (SourceRef kind
 *   'local') and never require UNITSYNC_READ_TOKEN.
 * Consumers: backend/src/build/deployment-env.ts, backend/src/build/release-pair.ts, backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts, backend/src/commands/deploy-orchestration.ts, backend/src/commands/migration-safety.ts, backend/src/control-tower.ts, cli/src/commands/deploy-orchestration.ts, cli/src/commands/dry-run.ts, cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/SourceRefScreen.tsx, cli/src/ui/shell/run-build-leaf.ts, cli/src/ui/shell/run-deploy-or-migrate.ts, cli/src/ui/shell/selection-flow-handlers.ts, cli/src/ui/shell/selection-types.ts, cli/src/ui/shell/use-selection-effects.ts, cli/src/ui/shell/use-selection-flow.ts, cli/src/ui/wizard.ts
 * Feature: UnitSync deploy control tower — source-ref selection.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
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
/** Exported so any git subprocess call against a source-ref-resolved path
 * (a managed-clone worktree, or the managed clone itself) gets the same
 * ambient-GIT_*-env immunity — build.ts's gitSha() and migration-safety.ts's
 * git() helper both now run against these paths too, not just a plain
 * repoRoot() checkout, so the same caller-interference risk applies. */
export function cleanGitEnv(): NodeJS.ProcessEnv {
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

/** Embed a token into an https remote URL for a ONE-SHOT git invocation only
 * — never pass this to a command that persists a remote's URL (e.g. `git
 * clone <url>` on its own, or `git remote add`/`set-url`); git always writes
 * whatever URL `clone` was given into the new repo's config, so a credential
 * embedded there would sit on disk in plaintext indefinitely. `git fetch
 * <url> ...` (a URL positional, not `origin`) is the one form that uses a
 * URL for a single fetch without writing it anywhere. Module-private —
 * production always calls it with unitsyncRemoteUrl(); tests exercise it
 * indirectly via ensureManagedCloneFrom with a local fixture URL. */
function authenticatedUrl(baseUrl: string, token: string): string {
  return baseUrl.replace('https://', `https://x-access-token:${token}@`);
}

/** Strip any embedded credential from a git subprocess error before it is
 * ever thrown, logged, or printed. Node's child_process embeds the full
 * argv (including an authenticated URL) into a failed exec's error message —
 * this is the ONLY chokepoint that error text passes through in this file.
 * Exported for direct unit testing (a security-critical invariant). */
export function redactToken(message: string): string {
  return message.replace(/:\/\/x-access-token:[^@]+@/g, '://x-access-token:***@');
}

async function runGit(args: string[], opts: { cwd?: string } = {}): Promise<void> {
  try {
    await execFileAsync('git', args, { ...opts, env: cleanGitEnv() });
  } catch (e) {
    const original = e as Error;
    // `original` may embed the authenticated remote URL (with
    // UNITSYNC_READ_TOKEN) in its message via Node's child_process
    // argv-in-error-message behavior. Attaching it as `cause` would defeat
    // redactToken() below — console.log/util.inspect both print `.cause`
    // recursively, unredacted, printing the live token straight to the
    // terminal on any clone/fetch failure.
    // eslint-disable-next-line preserve-caught-error -- deliberate, see above
    throw new Error(redactToken(original.message));
  }
}

const MIRROR_REFSPECS = ['+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*'];

/**
 * Ensure a managed mirror at `clonePath` exists (create an empty bare repo
 * if absent — NEVER `git clone` the actual source, see below) and fetch it
 * from `baseUrl` (refreshing tags + branches) using `token`. Fetch always
 * runs, including right after creating a fresh empty repo, since
 * unitsync-core is private and an authenticated fetch is the only way to
 * populate it.
 *
 * The token never touches anything persisted to disk: `git init --bare`
 * creates an empty repo with no credential-bearing URL anywhere in it (a
 * `clone` of the actual, private, token-gated source would necessarily
 * write that URL into `origin`'s config — this sidesteps that entirely by
 * never cloning). Every fetch — including the very first one — passes the
 * authenticated URL as a one-shot POSITIONAL argument to `git fetch <url>
 * <refspecs>` rather than `git fetch origin`; git does not write a
 * positional fetch URL back into the repo's config, unlike `clone`/`remote
 * add`/`remote set-url`. `--no-write-fetch-head` additionally skips writing
 * FETCH_HEAD (which records "branch X of <url>" — empirically verified on
 * git 2.50.1 that the userinfo is stripped before it lands there, but this
 * removes any doubt across git versions rather than relying on that).
 *
 * Exported for tests — production always calls it via ensureManagedClone()
 * with the real managed clone path/remote; tests substitute a local fixture
 * path/URL so this security-critical invariant is verified without network.
 */
export async function ensureManagedCloneFrom(clonePath: string, baseUrl: string, token: string): Promise<void> {
  if (!existsSync(clonePath)) {
    await runGit(['init', '--bare', clonePath]);
  }
  const remote = authenticatedUrl(baseUrl, token);
  try {
    await runGit(['fetch', remote, ...MIRROR_REFSPECS, '--prune', '--no-write-fetch-head'], { cwd: clonePath });
  } catch (e) {
    throw new Error(
      `Could not fetch the managed unitsync-core clone at '${clonePath}': ${(e as Error).message}. ` +
        `If this persists, delete '${clonePath}' to force a re-clone.`,
      { cause: e },
    );
  }
}

/** Ensure the real managed clone (unitsync-core) is present and up to date. */
export async function ensureManagedClone(): Promise<void> {
  await ensureManagedCloneFrom(managedClonePath(), unitsyncRemoteUrl(), readAccessToken());
}

interface DevelopCommit {
  readonly sha: string;
  readonly subject: string;
  readonly relativeDate: string;
}

export interface RefCatalog {
  readonly developCommits: DevelopCommit[];
  readonly releaseTags: string[];
  readonly branches: string[];
}

/** A live, GitHub-sourced catalog for the web build picker. It intentionally
 * carries only public ref metadata; the token stays server-side and the actual
 * build resolution still happens through the managed clone below. */
export interface GitHubRefCatalog {
  readonly branches: readonly { readonly name: string; readonly sha: string }[];
  readonly releaseTags: readonly { readonly name: string; readonly sha: string }[];
  readonly fetchedAt: string;
}

export type SourceRefRequest =
  | { readonly kind: 'develop' }
  | { readonly kind: 'develop-commit'; readonly sha: string }
  | { readonly kind: 'release'; readonly tag: string }
  | { readonly kind: 'branch'; readonly name: string }
  | { readonly kind: 'custom'; readonly value: string }
  | { readonly kind: 'local'; readonly path: string };

const SEMVER_TAG = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

interface GitHubBranch {
  readonly name?: unknown;
  readonly commit?: { readonly sha?: unknown };
}

interface GitHubTag {
  readonly name?: unknown;
  readonly commit?: { readonly sha?: unknown };
}

/** Fetch branches and release tags directly from GitHub for the web console.
 * Build execution resolves the selected value again from the managed mirror,
 * so a ref that moves between selection and confirmation cannot be trusted by
 * this display catalog alone. */
export async function fetchGitHubRefCatalog(
  token = readAccessToken(),
  request: typeof fetch = fetch,
): Promise<GitHubRefCatalog> {
  const [branches, tags] = await Promise.all([
    fetchGitHubPages<GitHubBranch>('/branches', token, request),
    fetchGitHubPages<GitHubTag>('/tags', token, request),
  ]);
  return {
    branches: branches.flatMap((branch) =>
      typeof branch.name === 'string' && typeof branch.commit?.sha === 'string'
        ? [{ name: branch.name, sha: branch.commit.sha }]
        : [],
    ),
    releaseTags: tags.flatMap((tag) =>
      typeof tag.name === 'string' && SEMVER_TAG.test(tag.name) && typeof tag.commit?.sha === 'string'
        ? [{ name: tag.name, sha: tag.commit.sha }]
        : [],
    ),
    fetchedAt: new Date().toISOString(),
  };
}

async function fetchGitHubPages<T>(
  path: string,
  token: string,
  request: typeof fetch,
): Promise<T[]> {
  const pages: T[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await request(`https://api.github.com/repos/sandjaie/unitsync${path}?per_page=100&page=${page}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2026-03-10',
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub could not list UnitSync refs (${response.status} ${response.statusText}).`);
    }
    const values = await response.json();
    if (!Array.isArray(values)) throw new Error('GitHub returned an invalid UnitSync ref catalog.');
    pages.push(...(values as T[]));
    if (values.length < 100 || !response.headers.get('link')?.includes('rel="next"')) break;
  }
  return pages;
}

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

/**
 * Every semver `vX.Y.Z[-pre]` tag in the managed clone, git-sorted newest
 * first (`--sort=-v:refname`) — NOT the same ordering as latestReleaseTag()'s
 * semver-aware comparison: git's version-sort ranks a pre-release ABOVE its
 * plain release (e.g. v1.0.1-alpha before v1.0.1), the exact ambiguity
 * latestReleaseTag() exists to resolve. Callers that need "the latest" MUST
 * pass this full, unsliced list to latestReleaseTag() — truncating first
 * (e.g. to the display window listRefs() uses for the picker) can silently
 * discard the stable release, leaving only the pre-release to "win" by
 * default with nothing left to compare against.
 *
 * Exported for direct testing of this exact invariant.
 */
export async function allSemverReleaseTags(clonePath: string): Promise<string[]> {
  const allTags = (await git(clonePath, ['tag', '--sort=-v:refname'])).split('\n').filter(Boolean);
  return allTags.filter((tag) => SEMVER_TAG.test(tag));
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

  const releaseTags = (await allSemverReleaseTags(clonePath)).slice(0, releaseLimit);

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
        // Resolve against the FULL semver tag set, not listRefs()'s
        // display-truncated releaseTags — git's --sort=-v:refname ranks a
        // pre-release ABOVE its plain release (e.g. v1.0.1-alpha before
        // v1.0.1), the exact ambiguity latestReleaseTag()'s comparison
        // exists to resolve; truncating before it runs can silently hand it
        // only the pre-release, with no stable tag left to compare against.
        const allSemverTags = await allSemverReleaseTags(clonePath);
        const latest = latestReleaseTag(allSemverTags);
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
  // A worktree always has a `.git` FILE (not directory) pointing back at the
  // managing repo's gitdir — existsSync(dir) alone would silently reuse a
  // stale/partial/manually-corrupted leftover from an interrupted prior run
  // and only fail much later at assertAppRepo(), with a misdirecting message
  // ("check --repo/UNITSYNC_REPO") that has nothing to do with the actual
  // fix (delete this worktree dir and let it recreate).
  if (existsSync(dir) && existsSync(join(dir, '.git'))) return dir;
  if (existsSync(dir)) {
    await execFileAsync('git', ['worktree', 'remove', '--force', dir], { cwd: clonePath, env: cleanGitEnv() }).catch(
      () => rm(dir, { recursive: true, force: true }),
    );
  }
  await execFileAsync('git', ['worktree', 'add', '--detach', dir, ref.sha], { cwd: clonePath, env: cleanGitEnv() });
  return dir;
}

/** Human-readable label for logs/audit — every SourceRef already carries one
 * except 'local', which has a path instead. */
export function sourceRefLabel(ref: SourceRef): string {
  return ref.kind === 'local' ? `local:${ref.path}` : ref.label;
}

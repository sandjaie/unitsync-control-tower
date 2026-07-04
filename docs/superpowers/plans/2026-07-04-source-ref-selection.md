# Source-Ref Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let `uct build`/`uct deploy` select which unitsync-core git ref (develop tip, a recent develop commit, a release tag, a branch, an arbitrary tag/branch/sha, or the local `--repo` working copy as-is) to build from, primarily via an interactive picker, with a `--ref` flag for CI/scripting.

**Architecture:** A new `src/build/source-ref.ts` module owns a managed bare mirror clone of unitsync-core (`~/.uct/unitsync-source.git`, fetched via `UNITSYNC_READ_TOKEN`) and all git plumbing to list/resolve refs and materialize a chosen ref into a reusable worktree (`~/.uct/worktrees/<sha>`). `src/build/docker.ts`'s tag scheme generalizes from the hardcoded `develop-<sha>-<unique>` to a `{kind}-...-<sha>-<unique>` family, with the parser extracting only the trailing sha. `src/ui/wizard.ts` gets a new `pickSourceRef()` prompt inserted before target selection in both build and deploy flows. `src/cli/args.ts` gets a `--ref` flag, mutually exclusive with `--repo`/`UNITSYNC_REPO`. Everything downstream that currently calls `repoRoot(repoOverride)` + `gitSha(root)` switches to resolving a `SourceRef` first and deriving `root`/`sha` from it.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), Node.js `child_process`/`fs`, `@clack/prompts` 0.7.0, `node:test` + `node:assert/strict`.

## Global Constraints

- No new runtime dependencies — use `node:child_process` (`execFileSync`/`spawn`) for all git operations, matching existing code in `docker.ts`/`migration-safety.ts`.
- All new git plumbing must be unit-testable against a local fixture bare repo created in a temp dir — no real network/GitHub access in tests.
- `--ref` and `--repo`/`UNITSYNC_REPO` are mutually exclusive; passing both is a parse-time error (fail fast, matches existing `args.ts` conventions like the `--migrate-only`/`--backend-only` mutual exclusion check).
- `--ci` mode never prompts; `--ref` defaults to `develop` when omitted in CI (today's implicit behavior, made explicit).
- The managed clone must never be treated as a substitute for `--repo`/`UNITSYNC_REPO`: passing `--repo` skips the managed clone and `UNITSYNC_READ_TOKEN` entirely (today's `repoRoot()` behavior is preserved unchanged for that path).
- `deployTagSha()` must keep working on tags already in ECR (the existing `develop-<sha>-...` scheme) — this is a superset generalization, not a breaking rename.
- Every new source file gets the existing header comment convention (`File:`/`Purpose:`/`Consumers:`/`Feature:`), enforced by `scripts/pre-commit/check-source-headers.mjs` and `check-header-consumers.mjs`.
- Match existing code style: no comments explaining *what* code does, only non-obvious *why*; `readonly` on interface fields; explicit return types on exported functions.

---

## File Structure

New files:
- `src/build/source-ref.ts` — managed clone lifecycle, ref listing/resolution, worktree materialization. Pure git plumbing + one `SourceRef` type.
- `tests/source-ref.test.ts` — unit tests against a local fixture bare repo.
- `docs/HOW-TO-USE.md` — end-to-end operator guide (final task).

Modified files:
- `src/build/docker.ts` — generalize `deployTag`/`deployTagSha` to the ref-kind-aware scheme.
- `src/commands/build.ts` — `buildBackendImages`/`buildTargetsForSelection` accept a resolved `SourceRef` (or continue to accept `repoOverride` for the `local` kind) instead of only `repoOverride`.
- `src/commands/dry-run.ts` — `deployDryRun`/`buildDryRun` print the resolved ref alongside repo/sha.
- `src/commands/migration-safety.ts` — `deployTagSha` consumer; no logic change needed (already sha-only), but verify against the new tag shapes.
- `src/audit.ts` — `AuditRecord`/`buildDeployAuditRecord` gain a `sourceRef` field.
- `src/ui/wizard.ts` — new `pickSourceRef()` prompt.
- `src/cli/args.ts` — new `--ref` flag, `ref`/`repo` mutual exclusion.
- `src/index.ts` — resolve `SourceRef` once per build/deploy/migrate action, thread it through.
- `README.md`, `docs/HANDOFF.md` — document `UNITSYNC_READ_TOKEN`, `--ref`, managed clone location.

---

### Task 1: `SourceRef` type + managed clone lifecycle

**Files:**
- Create: `src/build/source-ref.ts`
- Test: `tests/source-ref.test.ts`

**Interfaces:**
- Consumes: nothing from other tasks (foundation task).
- Produces:
  - `export type SourceRef = { kind: 'develop'; sha: string; label: string } | { kind: 'release'; tag: string; sha: string; label: string } | { kind: 'branch'; name: string; sha: string; label: string } | { kind: 'custom'; value: string; sha: string; label: string } | { kind: 'local'; path: string };`
  - `export function managedClonePath(): string` — `$UCT_HOME/.uct/unitsync-source.git` style path (`~/.uct/unitsync-source.git`, `UCT_HOME` env var override for tests, mirroring `UCT_AUDIT_DIR`'s pattern in `audit.ts`).
  - `export function worktreePath(sha: string): string` — `~/.uct/worktrees/<sha>`.
  - `export async function ensureManagedClone(remoteUrl: string, token: string): Promise<void>` — clones if absent, fetches (tags + branches) if present.
  - `export function unitsyncRemoteUrl(): string` — returns `https://github.com/sandjaie/UnitSync.git` (hardcoded constant, matches the real remote confirmed during design).
  - `export function readAccessToken(): string` — reads `UNITSYNC_READ_TOKEN`, throws a clear error naming the env var if unset.

**Step 1: Write the failing test for `managedClonePath`/`worktreePath`**

```typescript
// tests/source-ref.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { managedClonePath, worktreePath, readAccessToken, unitsyncRemoteUrl } from '../src/build/source-ref.js';

describe('managedClonePath', () => {
  it('defaults under $HOME/.uct, overridable via UCT_HOME', () => {
    const savedHome = process.env.HOME;
    const savedUctHome = process.env.UCT_HOME;
    try {
      process.env.HOME = '/home/op';
      delete process.env.UCT_HOME;
      assert.equal(managedClonePath(), '/home/op/.uct/unitsync-source.git');

      process.env.UCT_HOME = '/custom/uct';
      assert.equal(managedClonePath(), '/custom/uct/unitsync-source.git');
    } finally {
      if (savedHome !== undefined) process.env.HOME = savedHome; else delete process.env.HOME;
      if (savedUctHome !== undefined) process.env.UCT_HOME = savedUctHome; else delete process.env.UCT_HOME;
    }
  });
});

describe('worktreePath', () => {
  it('is namespaced under the same UCT_HOME by sha', () => {
    process.env.UCT_HOME = '/custom/uct';
    assert.equal(worktreePath('abc1234'), '/custom/uct/worktrees/abc1234');
    delete process.env.UCT_HOME;
  });
});

describe('readAccessToken', () => {
  it('throws a clear, actionable error when UNITSYNC_READ_TOKEN is unset', () => {
    const saved = process.env.UNITSYNC_READ_TOKEN;
    try {
      delete process.env.UNITSYNC_READ_TOKEN;
      assert.throws(() => readAccessToken(), /UNITSYNC_READ_TOKEN/);
    } finally {
      if (saved !== undefined) process.env.UNITSYNC_READ_TOKEN = saved;
    }
  });

  it('returns the token when set', () => {
    process.env.UNITSYNC_READ_TOKEN = 'ghp_test123';
    assert.equal(readAccessToken(), 'ghp_test123');
    delete process.env.UNITSYNC_READ_TOKEN;
  });
});

describe('unitsyncRemoteUrl', () => {
  it('points at the UnitSync GitHub repo', () => {
    assert.equal(unitsyncRemoteUrl(), 'https://github.com/sandjaie/UnitSync.git');
  });
});
```

- [ ] **Step 1: Write the failing test above** at `tests/source-ref.test.ts`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/source-ref.test.ts`
Expected: FAIL — `Cannot find module '../src/build/source-ref.js'`

- [ ] **Step 3: Write the implementation**

```typescript
// src/build/source-ref.ts
/**
 * File: src/build/source-ref.ts
 * Purpose: Managed, read-only mirror clone of unitsync-core — independent of
 *   any local ~/dev/unitsync checkout — used to resolve and materialize a
 *   chosen git ref (develop tip, a develop commit, a release tag, a branch,
 *   or an arbitrary tag/branch/sha) into a reusable worktree for building.
 *   `--repo`/UNITSYNC_REPO bypass this module entirely (SourceRef kind
 *   'local') and never require UNITSYNC_READ_TOKEN.
 * Consumers: commands/build.ts, commands/dry-run.ts, ui/wizard.ts, index.ts.
 * Feature: UnitSync deploy control tower — source-ref selection.
 */

import { execFile, execFileSync } from 'node:child_process';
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
    );
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/source-ref.test.ts`
Expected: PASS (all 5 assertions)

- [ ] **Step 5: Typecheck**

Run: `npm run test:typecheck`
Expected: no errors

- [ ] **Step 6: Commit**

```bash
git add src/build/source-ref.ts tests/source-ref.test.ts
git commit -m "feat(source-ref): add managed clone lifecycle for unitsync-core"
```

---

### Task 2: Ref listing and resolution against the managed clone

**Files:**
- Modify: `src/build/source-ref.ts`
- Modify: `tests/source-ref.test.ts`

**Interfaces:**
- Consumes: `managedClonePath()`, `worktreePath()` from Task 1.
- Produces:
  - `export interface DevelopCommit { readonly sha: string; readonly subject: string; readonly relativeDate: string }`
  - `export interface RefCatalog { readonly developCommits: DevelopCommit[]; readonly releaseTags: string[]; readonly branches: string[] }`
  - `export async function listRefs(clonePath: string, opts?: { developLimit?: number; releaseLimit?: number }): Promise<RefCatalog>`
  - `export async function resolveRef(clonePath: string, value: string): Promise<string>` — resolves any tag/branch/sha to a full 40-char commit sha via `git rev-parse`, throwing a clear "not found" error listing what tags/branches *do* exist when resolution fails.
  - `export function latestReleaseTag(tags: readonly string[]): string | null` — highest semver `vX.Y.Z` tag, pure function (no git call) so it's trivially unit-testable with fixture tag lists.

**Step 1: Write the failing tests**

Append to `tests/source-ref.test.ts`:

```typescript
import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { listRefs, resolveRef, latestReleaseTag } from '../src/build/source-ref.js';

describe('latestReleaseTag', () => {
  it('picks the highest semver tag', () => {
    assert.equal(latestReleaseTag(['v1.4.1', 'v1.4.2', 'v1.3.0']), 'v1.4.2');
  });

  it('ignores non-semver tags mixed in', () => {
    assert.equal(latestReleaseTag(['v1.4.2', 'not-a-version', 'staging-snapshot']), 'v1.4.2');
  });

  it('handles pre-release suffixes by ranking the plain release higher', () => {
    assert.equal(latestReleaseTag(['v1.5.0-rc.1', 'v1.4.9']), 'v1.5.0-rc.1');
  });

  it('returns null when there are no semver tags', () => {
    assert.equal(latestReleaseTag(['nightly', 'wip']), null);
    assert.equal(latestReleaseTag([]), null);
  });
});

/** Build a small local bare+working repo pair to exercise real git plumbing
 * without any network dependency. Returns the bare clone path (what
 * listRefs/resolveRef operate on) and a cleanup function. */
function fixtureClone(): { clonePath: string; cleanup: () => void } {
  const workDir = mkdtempSync(join(tmpdir(), 'uct-src-work-'));
  const bareDir = mkdtempSync(join(tmpdir(), 'uct-src-bare-'));
  const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });

  git(['init', '-q', '-b', 'develop'], workDir);
  git(['config', 'user.email', 'test@example.com'], workDir);
  git(['config', 'user.name', 'Test'], workDir);
  writeCommit(workDir, 'first.txt', 'one', 'first commit');
  writeCommit(workDir, 'second.txt', 'two', 'second commit');
  git(['tag', 'v1.0.0'], workDir);
  writeCommit(workDir, 'third.txt', 'three', 'third commit');
  git(['tag', 'v1.1.0'], workDir);
  git(['branch', 'feature/foo'], workDir);

  git(['clone', '--bare', workDir, bareDir], workDir);

  return {
    clonePath: bareDir,
    cleanup: () => {
      rmSync(workDir, { recursive: true, force: true });
      rmSync(bareDir, { recursive: true, force: true });
    },
  };
}

function writeCommit(cwd: string, file: string, content: string, message: string): void {
  execFileSync('git', ['commit', '--allow-empty', '-q', '-m', message], { cwd });
  void file;
  void content;
}

describe('listRefs', () => {
  it('lists develop commits (newest first), release tags (newest first), and branches', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      const catalog = await listRefs(clonePath, { developLimit: 5, releaseLimit: 5 });
      assert.equal(catalog.developCommits.length, 3);
      assert.equal(catalog.developCommits[0]?.subject, 'third commit');
      assert.deepEqual(catalog.releaseTags, ['v1.1.0', 'v1.0.0']);
      assert.deepEqual(catalog.branches, ['feature/foo']);
    } finally {
      cleanup();
    }
  });

  it('respects developLimit/releaseLimit', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      const catalog = await listRefs(clonePath, { developLimit: 2, releaseLimit: 1 });
      assert.equal(catalog.developCommits.length, 2);
      assert.equal(catalog.releaseTags.length, 1);
    } finally {
      cleanup();
    }
  });
});

describe('resolveRef', () => {
  it('resolves a tag, a branch, and develop (HEAD) to full shas', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      const devSha = await resolveRef(clonePath, 'develop');
      const tagSha = await resolveRef(clonePath, 'v1.0.0');
      const branchSha = await resolveRef(clonePath, 'feature/foo');
      assert.match(devSha, /^[0-9a-f]{40}$/);
      assert.match(tagSha, /^[0-9a-f]{40}$/);
      assert.equal(branchSha, devSha); // feature/foo was branched off tip
    } finally {
      cleanup();
    }
  });

  it('throws a clear error listing available tags when the ref is not found', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      await assert.rejects(
        () => resolveRef(clonePath, 'v9.9.9'),
        (e: Error) => e.message.includes('v9.9.9') && e.message.includes('v1.1.0'),
      );
    } finally {
      cleanup();
    }
  });
});
```

- [ ] **Step 1: Write the tests above.**

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/source-ref.test.ts`
Expected: FAIL — `listRefs`/`resolveRef`/`latestReleaseTag` not exported

- [ ] **Step 3: Implement `latestReleaseTag`, `listRefs`, `resolveRef`**

Append to `src/build/source-ref.ts`:

```typescript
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
  const { stdout } = await execFileAsync('git', args, { cwd: clonePath, encoding: 'utf8' });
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

  const allTags = (await git(clonePath, ['tag', '--sort=-creatordate'])).split('\n').filter(Boolean);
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/source-ref.test.ts`
Expected: PASS (all cases including the fixture-repo git plumbing tests)

- [ ] **Step 5: Typecheck + lint**

Run: `npm run test:typecheck && npm run lint`
Expected: no errors

- [ ] **Step 6: Commit**

```bash
git add src/build/source-ref.ts tests/source-ref.test.ts
git commit -m "feat(source-ref): list and resolve unitsync-core refs"
```

---

### Task 3: Worktree materialization + `resolveSourceRef` entry point

**Files:**
- Modify: `src/build/source-ref.ts`
- Modify: `tests/source-ref.test.ts`

**Interfaces:**
- Consumes: `ensureManagedClone`, `resolveRef`, `latestReleaseTag`, `listRefs`, `worktreePath`, `SourceRef` from Tasks 1-2.
- Produces:
  - `export type SourceRefRequest = { readonly kind: 'develop' } | { readonly kind: 'develop-commit'; readonly sha: string } | { readonly kind: 'release'; readonly tag: 'latest' | string } | { readonly kind: 'branch'; readonly name: string } | { readonly kind: 'custom'; readonly value: string } | { readonly kind: 'local'; readonly path: string };`
  - `export async function resolveSourceRef(request: SourceRefRequest): Promise<SourceRef>` — the ONE function everything downstream calls. For every kind except `local`, this calls `ensureManagedClone()`, resolves the sha, and returns the tagged `SourceRef`. For `local`, returns `{ kind: 'local', path: request.path }` with no fetch, no token read.
  - `export async function materializeSourceRef(ref: SourceRef): Promise<string>` — returns the directory to build from: for `local`, returns `ref.path` unchanged; for every other kind, ensures a worktree exists at `worktreePath(ref.sha)` (creating it via `git worktree add --detach` from the managed clone if absent, reusing if present) and returns that path.

**Step 1: Write the failing tests**

Append to `tests/source-ref.test.ts`:

```typescript
import { resolveSourceRef, materializeSourceRef } from '../src/build/source-ref.js';

describe('materializeSourceRef', () => {
  it('returns the local path unchanged for kind "local", with no clone/fetch', async () => {
    const dir = await materializeSourceRef({ kind: 'local', path: '/some/local/path' });
    assert.equal(dir, '/some/local/path');
  });

  it('creates and reuses a worktree for a non-local ref', async () => {
    const { clonePath, cleanup } = fixtureClone();
    const savedUctHome = process.env.UCT_HOME;
    const uctHomeDir = mkdtempSync(join(tmpdir(), 'uct-home-'));
    process.env.UCT_HOME = uctHomeDir;
    try {
      const sha = await resolveRef(clonePath, 'v1.0.0');
      const ref = { kind: 'release', tag: 'v1.0.0', sha, label: 'v1.0.0' } as const;

      const dir1 = await materializeSourceRefFrom(clonePath, ref);
      assert.equal(existsSync(join(dir1, '.git')), true);

      const dir2 = await materializeSourceRefFrom(clonePath, ref);
      assert.equal(dir2, dir1); // reused, not recreated
    } finally {
      cleanup();
      rmSync(uctHomeDir, { recursive: true, force: true });
      if (savedUctHome !== undefined) process.env.UCT_HOME = savedUctHome; else delete process.env.UCT_HOME;
    }
  });
});
```

Since `materializeSourceRef` in production always reads the managed clone path via `managedClonePath()`, but the test fixture clone lives at a temp path, add a thin test-only seam: export `materializeSourceRefFrom(clonePath: string, ref: SourceRef): Promise<string>` as the real implementation, with `materializeSourceRef` calling it with `managedClonePath()`. This avoids a test ever needing to fake `homedir()`.

Update the test import line to include `materializeSourceRefFrom` and `existsSync` (from `node:fs`), and `resolveRef` (already imported in Task 2).

- [ ] **Step 1: Write the tests above**, adjusting imports as noted.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/source-ref.test.ts`
Expected: FAIL — `resolveSourceRef`/`materializeSourceRef`/`materializeSourceRefFrom` not exported

- [ ] **Step 3: Implement**

Append to `src/build/source-ref.ts`:

```typescript
export type SourceRefRequest =
  | { readonly kind: 'develop' }
  | { readonly kind: 'develop-commit'; readonly sha: string }
  | { readonly kind: 'release'; readonly tag: 'latest' | string }
  | { readonly kind: 'branch'; readonly name: string }
  | { readonly kind: 'custom'; readonly value: string }
  | { readonly kind: 'local'; readonly path: string };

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
  await execFileAsync('git', ['worktree', 'add', '--detach', dir, ref.sha], { cwd: clonePath });
  return dir;
}
```

Add `existsSync` to the existing `node:fs` import at the top of `src/build/source-ref.ts` (it is not yet imported there — only used in Task 1's clone-exists check, which already needs it; verify the import list includes it).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/source-ref.test.ts`
Expected: PASS

- [ ] **Step 5: Typecheck + lint**

Run: `npm run test:typecheck && npm run lint`
Expected: no errors

- [ ] **Step 6: Commit**

```bash
git add src/build/source-ref.ts tests/source-ref.test.ts
git commit -m "feat(source-ref): resolve requests and materialize worktrees"
```

---

### Task 4: Generalize the ECR tag scheme by ref kind

**Files:**
- Modify: `src/build/docker.ts:104-120` (the `DEPLOY_TAG` regex, `deployTag`, `deployTagSha`)
- Modify: `tests/docker.test.ts:126-137` (existing `deploy tag scheme` describe block)

**Interfaces:**
- Consumes: nothing from other tasks (the tag scheme is independent of how a ref was resolved; it only needs to know the ref's *kind*, not the full `SourceRef`).
- Produces:
  - `export type TaggableRef` — new type, defined in this file, with one variant per taggable ref kind (`develop`, `release`, `branch`, `custom`, `local`). Deliberately narrower than `SourceRef` (Task 1): it carries only what the tag needs (e.g. `release`'s `tag` string), never a `sha` (the caller already has that separately) or a `label`.
  - `export function deployTag(ref: TaggableRef, gitSha: string): string` — signature CHANGES from `(gitSha: string)` to `(ref: TaggableRef, gitSha: string)`. Callers updated in Task 5.
  - `export function deployTagSha(tag: string): string | null` — signature unchanged, but the regex now matches all four prefixes.

**Step 1: Write the failing tests**

Replace the `deploy tag scheme` describe block in `tests/docker.test.ts` (currently lines 126-137) with:

```typescript
describe('deploy tag scheme (writer and parser stay in sync across ref kinds)', () => {
  const sha = 'abc1234def5678900000000000000000000000ff';

  it('tags a develop build as develop-<sha>-<unique>', () => {
    const tag = deployTag({ kind: 'develop' }, sha);
    assert.match(tag, /^develop-abc1234-/);
    assert.equal(deployTagSha(tag), sha.slice(0, 7));
  });

  it('tags a release build as release-<slug>-<sha>-<unique>', () => {
    const tag = deployTag({ kind: 'release', tag: 'v1.4.2' }, sha);
    assert.match(tag, /^release-v1-4-2-abc1234-/);
    assert.equal(deployTagSha(tag), sha.slice(0, 7));
  });

  it('tags a branch/custom build as ref-<slug>-<sha>-<unique>', () => {
    const branchTag = deployTag({ kind: 'branch', name: 'feature/foo' }, sha);
    assert.match(branchTag, /^ref-feature-foo-abc1234-/);
    assert.equal(deployTagSha(branchTag), sha.slice(0, 7));

    const customTag = deployTag({ kind: 'custom', value: 'abc1234def' }, sha);
    assert.match(customTag, /^ref-/);
    assert.equal(deployTagSha(customTag), sha.slice(0, 7));
  });

  it('tags a local build as local-<sha>-<unique>', () => {
    const tag = deployTag({ kind: 'local' }, sha);
    assert.match(tag, /^local-abc1234-/);
    assert.equal(deployTagSha(tag), sha.slice(0, 7));
  });

  it('rejects tags outside the scheme', () => {
    assert.equal(deployTagSha('latest'), null);
    assert.equal(deployTagSha('develop-nothex-x'), null);
    assert.equal(deployTagSha('release-abc1234'), null);
  });
});
```

- [ ] **Step 1: Write the tests above**, importing `deployTag`/`deployTagSha` (already imported) — no new import needed since `TaggableRef`-shaped literals are passed inline.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/docker.test.ts`
Expected: FAIL — `deployTag` still takes a single `string` argument, so these two-argument calls are a type/arity mismatch

- [ ] **Step 3: Implement the generalized tag scheme**

In `src/build/docker.ts`, replace lines 104-120 (the `DEPLOY_TAG` regex through `deployTagSha`):

```typescript
/**
 * The pushed-tag scheme encodes the ref kind so migration-safety and
 * `uct status` can show what was actually built, not just assume develop:
 *   develop  -> develop-<sha7>-<unique>
 *   release  -> release-<tag>-<sha7>-<unique>
 *   branch/custom -> ref-<slug>-<sha7>-<unique>
 *   local    -> local-<sha7>-<unique>
 * The migration-safety preflight recovers the live backend commit by parsing
 * the trailing <sha7> back out of ECR tags — keep the writer (deployTag) and
 * the parser (deployTagSha) in sync on that trailing group regardless of
 * prefix.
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

function tagPrefix(ref: TaggableRef): string {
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
```

The Step 1 tests already match this signature exactly — no test rewrite needed, they should now pass unchanged.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/docker.test.ts`
Expected: PASS (note: `release-v1.4.2` slugifies dots to dashes — `v1-4-2` — since ECR tags disallow dots adjacent to dashes in some registries; this is intentional slugification, confirmed by the regex above)

- [ ] **Step 5: Fix the `buildAndPush` call site to match the new signature**

`buildAndPush` in `src/build/docker.ts` (around line 154-172) currently calls `deployTag(gitSha)`. It doesn't yet know the `TaggableRef` — that's threaded in Task 5. For now, to keep the build green between tasks, update its signature to accept a `TaggableRef` parameter:

```typescript
export async function buildAndPush(
  target: BuildTarget,
  env: EnvConfig,
  root: string,
  gitSha: string,
  taggableRef: TaggableRef,
): Promise<{ tag: string; digest: string }> {
  const tag = deployTag(taggableRef, gitSha);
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
```

This will break `src/commands/build.ts`'s call to `buildAndPush` until Task 5 updates it — that's expected and fixed in the next task. Run typecheck now to confirm the ONLY new error is in `build.ts`:

Run: `npm run test:typecheck`
Expected: exactly one error, in `src/commands/build.ts`, about a missing argument to `buildAndPush`

- [ ] **Step 6: Commit**

```bash
git add src/build/docker.ts tests/docker.test.ts
git commit -m "feat(docker): generalize deploy tag scheme to encode ref kind"
```

(This commit intentionally leaves `build.ts` failing typecheck; Task 5 fixes it immediately after. If your workflow requires green-at-every-commit, squash Tasks 4+5 into one commit instead — call this out to the user before merging.)

---

### Task 5: Wire `SourceRef` through the build command

**Files:**
- Modify: `src/commands/build.ts`

**Interfaces:**
- Consumes: `SourceRef`, `resolveSourceRef`, `materializeSourceRef` from `source-ref.ts` (Tasks 1-3); `TaggableRef`, `buildAndPush` (new signature) from `docker.ts` (Task 4).
- Produces:
  - `export function taggableRefOf(ref: SourceRef): TaggableRef` — maps a resolved `SourceRef` to its `TaggableRef` (drops the extra fields `deployTag` doesn't need).
  - `buildBackendImages(clients, env, targets, sourceRef: SourceRef)` — signature CHANGES: `repoOverride?: string` param replaced by `sourceRef: SourceRef` (required — callers always resolve one first, defaulting to `{kind: 'local', path: repoRoot(repoOverride)}` when no `--ref` was given, preserving today's default behavior).
  - `buildTargetsForSelection(clients, env, targets, sourceRef: SourceRef)` — same param change.
  - `BuildResult.sourceRef?: SourceRef` — new field alongside the existing `gitSha`.

**Step 1: Update `src/commands/build.ts`**

```typescript
// src/commands/build.ts — updated imports and functions
import type { SourceRef } from '../build/source-ref.js';
import {
  buildTargets,
  dockerLogin,
  buildAndPush,
  assertAppRepo,
  type BackendImage,
  type TaggableRef,
} from '../build/docker.js';
import { materializeSourceRef } from '../build/source-ref.js';
// (repoRoot import removed from this file's direct use — sourceRef carries the resolved path)

export interface BuildResult {
  readonly images: BuiltImage[];
  readonly frontends: FrontendBuildResult[];
  /** App-repo commit the backend images were built from (audit trail). */
  readonly gitSha?: string;
  /** The resolved source ref the backend images were built from. */
  readonly sourceRef?: SourceRef;
}

/** Map a resolved SourceRef to the taggable-ref shape deployTag needs. */
export function taggableRefOf(ref: SourceRef): TaggableRef {
  switch (ref.kind) {
    case 'develop':
      return { kind: 'develop' };
    case 'release':
      return { kind: 'release', tag: ref.tag };
    case 'branch':
      return { kind: 'branch', name: ref.name };
    case 'custom':
      return { kind: 'custom', value: ref.value };
    case 'local':
      return { kind: 'local' };
  }
}

/** Build + push the backend/flyway targets that were selected; return refs
 * plus the exact SHA the images were built from (audit trail). */
export async function buildBackendImages(
  clients: AwsClients,
  env: EnvConfig,
  targets: BackendImage[],
  sourceRef: SourceRef,
): Promise<{ images: BuiltImage[]; gitSha: string }> {
  const root = await materializeSourceRef(sourceRef);
  assertAppRepo(root); // fail before building if this isn't the app repo
  const sha = gitSha(root);
  const taggableRef = taggableRefOf(sourceRef);
  const all = buildTargets(env);

  const login = p.spinner();
  login.start('Authenticating docker to ECR');
  try {
    const cred = await ecrLogin(clients, env);
    await dockerLogin(cred, root);
  } catch (e) {
    login.stop(`ECR login failed: ${(e as Error).message}`, 1);
    throw e;
  }
  login.stop('ECR login ✔');

  const built: BuiltImage[] = [];
  for (const key of targets) {
    const target = all[key];
    const s = p.spinner();
    s.start(`Building ${key} (linux/amd64) → ECR`);
    let tag: string;
    let digest: string;
    try {
      ({ tag, digest } = await buildAndPush(target, env, root, sha, taggableRef));
    } catch (e) {
      s.stop(`${key} build failed: ${(e as Error).message}`, 1);
      throw e;
    }
    const ref = `${env.ecr.registry}/${target.repo}@${digest}`;
    built.push({ target: key, tag, digest, ref });
    s.stop(`${key} pushed ${tag} (${digest.slice(0, 19)}…) ✔`);
  }
  return { images: built, gitSha: sha };
}

/** Build backend images and/or local frontend artifacts for a selected target set. */
export async function buildTargetsForSelection(
  clients: AwsClients,
  env: EnvConfig,
  targets: readonly BuildTargetKey[],
  sourceRef: SourceRef,
): Promise<BuildResult> {
  const backendTargets = targets.filter((t): t is BackendImage => t === 'backend' || t === 'flyway');
  const frontendTargets = targets.filter((t): t is FrontendBuildTarget =>
    t === 'cac' || t === 'platform' || t === 'docs',
  );

  const backendBuild =
    backendTargets.length > 0
      ? await buildBackendImages(clients, env, backendTargets, sourceRef)
      : undefined;
  const images = backendBuild?.images ?? [];
  const sha = backendBuild?.gitSha;

  const root = await materializeSourceRef(sourceRef);
  const frontends: FrontendBuildResult[] = [];
  for (const target of frontendTargets) {
    const s = p.spinner();
    s.start(`Building ${frontendLabel(target)} locally`);
    try {
      const [built] = await buildFrontendTargets(root, [target]);
      if (built) frontends.push(built);
      s.stop(`${frontendLabel(target)} built ✔`);
    } catch (e) {
      s.stop(`${frontendLabel(target)} build failed: ${(e as Error).message}`, 1);
      throw e;
    }
  }

  return { images, frontends, ...(sha ? { gitSha: sha } : {}), sourceRef };
}
```

Note: `gitSha` (the function, `export function gitSha(root: string): string`) is unchanged and stays in this file — `materializeSourceRef` returns a directory, and `gitSha(root)` still reads `HEAD` from it, which for every non-local kind equals the resolved `ref.sha` (a worktree checks out exactly that commit) and for `local` reads whatever is actually on disk (preserving today's exact behavior).

- [ ] **Step 2: Update `tests/docker.test.ts` and any existing `build.ts` tests for the new signatures**

Search for existing callers in tests:

Run: `grep -rn "buildBackendImages\|buildTargetsForSelection\|buildAndPush(" tests/ src/`

Update every call site found to pass a `SourceRef` (e.g. `{ kind: 'local', path: someRoot }`) instead of a `repoOverride` string, and `buildAndPush` calls to pass a `TaggableRef` as the 5th argument (e.g. `{ kind: 'local' }` for existing tests that don't care about ref kind).

- [ ] **Step 3: Run full test suite + typecheck**

Run: `npm test && npm run test:typecheck`
Expected: PASS, no errors

- [ ] **Step 4: Commit**

```bash
git add src/commands/build.ts tests/
git commit -m "feat(build): thread resolved SourceRef through build commands"
```

---

### Task 6: `--ref` CLI flag with `--repo` mutual exclusion

**Files:**
- Modify: `src/cli/args.ts`
- Modify: `tests/args.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `ParsedArgs.ref?: string` — raw string as typed (`develop`, `latest`, a tag, a branch, or a sha); parsing into a `SourceRefRequest` happens in `index.ts` (Task 8), not here, matching this file's existing "parse strings, don't resolve business logic" convention (`--targets` similarly stays string-shaped here and is interpreted in `build.ts`/`index.ts`).

**Step 1: Write the failing tests**

Add to `tests/args.test.ts` (find the existing describe blocks for `--repo`/mutual-exclusion patterns like `--migrate-only`/`--backend-only` and follow that style):

```typescript
describe('--ref', () => {
  it('parses --ref VALUE and --ref=VALUE', () => {
    assert.equal(parseArgs(['node', 'uct', 'build', '--ref', 'v1.4.2']).ref, 'v1.4.2');
    assert.equal(parseArgs(['node', 'uct', 'build', '--ref=develop']).ref, 'develop');
  });

  it('rejects --ref combined with --repo', () => {
    assert.throws(
      () => parseArgs(['node', 'uct', 'build', '--ref', 'develop', '--repo', '/x']),
      /--ref.*--repo|--repo.*--ref/,
    );
  });

  it('is undefined when not passed', () => {
    assert.equal(parseArgs(['node', 'uct', 'build']).ref, undefined);
  });
});
```

- [ ] **Step 1: Write the tests above.**

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/args.test.ts`
Expected: FAIL — `ref` is `undefined`-but-untyped / mutual exclusion not enforced

- [ ] **Step 3: Implement in `src/cli/args.ts`**

Add `ref?: string` to the `ParsedArgs` interface (near `repo?: string`):

```typescript
  readonly repo?: string;
  readonly ref?: string;
```

Add parsing in the `for` loop (near the `--repo` handling):

```typescript
    else if (a === '--ref') ref = requireValue(args, ++i, '--ref');
    else if (a?.startsWith('--ref=')) ref = a.slice('--ref='.length);
```

Declare `let ref: string | undefined;` alongside `let repo: string | undefined;`, and add the mutual-exclusion check right before the `return` statement:

```typescript
  if (ref !== undefined && repo !== undefined) {
    throw new Error('Choose either --ref or --repo, not both.');
  }
```

Add `...(ref ? { ref } : {}),` to the returned object, alongside the existing `...(repo ? { repo } : {}),`.

Also update the `printHelp()` usage block in `index.ts` (not this file, but keep this in mind for Task 8):
```
  --ref VALUE                       unitsync-core ref to build: develop, latest, a tag, branch, or sha
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/args.test.ts`
Expected: PASS

- [ ] **Step 5: Typecheck + lint**

Run: `npm run test:typecheck && npm run lint`
Expected: no errors

- [ ] **Step 6: Commit**

```bash
git add src/cli/args.ts tests/args.test.ts
git commit -m "feat(cli): add --ref flag, mutually exclusive with --repo"
```

---

### Task 7: Interactive ref picker in the wizard

**Files:**
- Modify: `src/ui/wizard.ts`
- Create: `tests/wizard-source-ref.test.ts` (new — `wizard.ts` currently has no dedicated test file; confirm via `grep -rn "ui/wizard" tests/` before assuming, and if one exists, add to it instead)

**Interfaces:**
- Consumes: `RefCatalog`, `SourceRefRequest` from `source-ref.ts` (Tasks 2-3).
- Produces: `export async function pickSourceRef(catalog: RefCatalog, latestRelease: string | null, localPath: string): Promise<SourceRefRequest>` — pure prompt function; catalog-fetching and resolution happen in `index.ts` (Task 8), keeping this file's existing "commands stay pure, wizard only prompts" boundary.

**Step 1: Check for an existing wizard test file**

Run: `grep -rln "pickAction\|pickBuildTargets\|pickDeployPlan" tests/`

If a file like `tests/wizard.test.ts` exists, add the new tests there instead of creating `tests/wizard-source-ref.test.ts`. (Wizard functions are thin `@clack/prompts` wrappers; if no test file exists today, that means these prompts have been manually verified rather than unit tested — follow that same precedent for `pickSourceRef` if so, and skip to Step 3, noting in the commit message that this matches existing coverage for `pickAction`/`pickBuildTargets`.)

- [ ] **Step 1: Run the grep above and decide test file placement accordingly.**

- [ ] **Step 2: Implement `pickSourceRef` in `src/ui/wizard.ts`**

Add near the top, alongside the other imports:

```typescript
import type { RefCatalog, SourceRefRequest } from '../build/source-ref.js';
```

Add the picker function, using `p.text` for the custom follow-up (reusing `unwrap` for cancel-handling, per the repo's existing convention):

```typescript
/** Build/deploy source-ref selection: the FIRST prompt in both flows.
 * Options are visually grouped via each entry's hint (develop / release /
 * branch / other) since @clack/prompts' `select` has no section dividers. */
export async function pickSourceRef(
  catalog: RefCatalog,
  latestRelease: string | null,
  localPath: string,
): Promise<SourceRefRequest> {
  type PickValue =
    | { readonly kind: 'develop' }
    | { readonly kind: 'develop-commit'; readonly sha: string }
    | { readonly kind: 'release'; readonly tag: string }
    | { readonly kind: 'branch'; readonly name: string }
    | { readonly kind: 'custom' }
    | { readonly kind: 'local' };

  const options: PromptOption<string>[] = [];
  const byValue = new Map<string, PickValue>();
  let n = 0;
  const add = (value: PickValue, label: string, hint: string) => {
    const key = `opt-${n++}`;
    byValue.set(key, value);
    options.push({ value: key, label, hint });
  };

  const [tip, ...rest] = catalog.developCommits;
  if (tip) add({ kind: 'develop' }, 'develop (tip)', `${tip.sha.slice(0, 7)} "${tip.subject}" (${tip.relativeDate})`);
  for (const commit of rest) {
    add(
      { kind: 'develop-commit', sha: commit.sha },
      'develop',
      `${commit.sha.slice(0, 7)} "${commit.subject}" (${commit.relativeDate})`,
    );
  }
  for (const tag of catalog.releaseTags) {
    add({ kind: 'release', tag }, tag, tag === latestRelease ? 'release · latest' : 'release');
  }
  for (const branch of catalog.branches) {
    add({ kind: 'branch', name: branch }, branch, 'branch');
  }
  add({ kind: 'custom' }, 'custom — type a tag, branch, or commit', 'other');
  add({ kind: 'local' }, `local working copy (${localPath}, as-is)`, 'no fetch');

  const chosenKey = unwrap(
    await p.select<PromptOption<string>[], string>({
      message: 'Build unitsync-core from:',
      options,
    }),
  );
  const chosen = byValue.get(chosenKey);
  if (!chosen) throw new Error(`internal: unmapped source-ref option '${chosenKey}'`);

  if (chosen.kind === 'custom') {
    const value = unwrap(
      await p.text({
        message: 'Enter a tag, branch, or commit sha:',
        validate: (v) => (v.trim() === '' ? 'Required' : undefined),
      }),
    );
    return { kind: 'custom', value: value.trim() };
  }
  if (chosen.kind === 'local') return { kind: 'local', path: localPath };
  return chosen;
}
```

- [ ] **Step 3: Write tests (or skip per Step 1's precedent check) covering:**
  - develop tip is always the first option, labeled with its commit subject/date
  - remaining develop commits appear as separate `develop` options
  - release tags appear, with the latest one hinted as "release · latest"
  - branches appear
  - picking "custom" triggers a follow-up text prompt and returns `{ kind: 'custom', value }`
  - picking "local" returns `{ kind: 'local', path: localPath }` with the exact path passed in

If a test file is created, mock `@clack/prompts`' `select`/`text` the same way any existing wizard test does (check `tests/` for a precedent mocking pattern before inventing one — if none exists, this is new ground; use `node:test`'s `mock.method` on the `p` module's exports, verifying against the actual `@clack/prompts` API surface confirmed earlier: `select`, `text`, `isCancel`, `cancel`).

- [ ] **Step 4: Run tests, typecheck, lint**

Run: `npm test && npm run test:typecheck && npm run lint`
Expected: PASS, no errors

- [ ] **Step 5: Commit**

```bash
git add src/ui/wizard.ts tests/
git commit -m "feat(wizard): add interactive source-ref picker"
```

---

### Task 8: Wire ref resolution into `index.ts` for build, deploy, and migrate

**Files:**
- Modify: `src/index.ts`
- Modify: `src/commands/dry-run.ts` (`deployDryRun`, `buildDryRun` signatures)
- Modify: `src/commands/migration-safety.ts` (`confirmMigrationSafety`, `scanCandidateMigrations` signatures)
- Modify: `src/audit.ts` (`AuditRecord`, `buildDeployAuditRecord`)

**Interfaces:**
- Consumes: `resolveSourceRef`, `materializeSourceRef`, `SourceRef`, `SourceRefRequest` (Tasks 1-3); `pickSourceRef` (Task 7); `ParsedArgs.ref` (Task 6); `buildTargetsForSelection(..., sourceRef)` (Task 5).
- Produces: `runAction` resolves ONE `SourceRef` per action invocation, before target/plan selection, and threads it everywhere `repoOverride` used to go.

**Step 1: Add a ref-resolution helper in `index.ts`**

Add these to `index.ts`'s existing import block (alongside the current `./build/docker.js` and `./ui/wizard.js` imports):

```typescript
import {
  resolveSourceRef,
  listRefs,
  latestReleaseTag,
  ensureManagedClone,
  managedClonePath,
  type SourceRef,
  type SourceRefRequest,
} from './build/source-ref.js';
```

And add `pickSourceRef` to the existing `import { pickAction, pickBuildTargets, pickDeployPlan, confirmDeploy } from './ui/wizard.js';` line.

Then add the helper functions (place them near `resolveDeployPlan`, which follows the same "resolve from flags, else prompt" shape):

```typescript
/** Resolve the SourceRef for this action: --ref flag > interactive picker
 * (unless --ci) > default develop tip. --repo/UNITSYNC_REPO short-circuits
 * to 'local' and is never combined with --ref (enforced at parse time). */
async function resolveActionSourceRef(
  ctx: { commandMode: boolean; opts: ParsedArgs },
  repo: string | undefined,
): Promise<SourceRef> {
  if (repo !== undefined) return { kind: 'local', path: repoRoot(repo) };

  if (ctx.opts.ref !== undefined) return resolveSourceRef(parseRefFlag(ctx.opts.ref));

  if (ctx.opts.ci) return resolveSourceRef({ kind: 'develop' });

  await ensureManagedClone();
  const catalog = await listRefs(managedClonePath());
  const latest = latestReleaseTag(catalog.releaseTags);
  const request = await pickSourceRef(catalog, latest, repoRoot(undefined));
  return resolveSourceRef(request);
}

function parseRefFlag(value: string): SourceRefRequest {
  if (value === 'develop') return { kind: 'develop' };
  if (value === 'latest') return { kind: 'release', tag: 'latest' };
  return { kind: 'custom', value };
}
```

- [ ] **Step 1: Add the helper and the consolidated imports** exactly as shown above.

- [ ] **Step 2: Call it once per build/deploy/migrate action, before target/plan selection**

In `runAction`, for the `'build'` case (around line 122):

```typescript
    case 'build': {
      const sourceRef = await resolveActionSourceRef(ctx, repo);
      const targets = ctx.opts.targets ?? (ctx.opts.ci ? ['backend', 'flyway'] : await pickBuildTargets());
      if (ctx.opts.dryRun) {
        buildDryRun(env, sourceRef, targets);
        break;
      }
      if (targets.length === 0) {
        p.log.info('No build targets selected.');
        break;
      }
      const built = await buildTargetsForSelection(clients, env, targets, sourceRef);
      // ...rest unchanged
```

For the `'migrate'`/`'deploy'` case (around line 150):

```typescript
    case 'migrate':
    case 'deploy': {
      const sourceRef = await resolveActionSourceRef(ctx, repo);
      const plan = /* unchanged */;
      if (!plan.deployBackend && !plan.runMigrate) { /* unchanged */ }
      if (ctx.opts.dryRun) {
        await deployDryRun(clients, env, sourceRef, plan, {
          allowContractMigrations: ctx.opts.allowContractMigrations,
        });
        break;
      }
      if (!assumeYes && !(await confirmDeploy(env.label, plan, await materializeSourceRef(sourceRef)))) {
        p.cancel('Deploy cancelled.');
        break;
      }
      if (plan.runMigrate) {
        const safety = await confirmMigrationSafety(clients, env, sourceRef, {
          allowContractMigrations: ctx.opts.allowContractMigrations,
          ci: ctx.opts.ci,
        });
        /* unchanged */
      }
      const requiredTargets: BuildTargetKey[] = /* unchanged */;
      const built = await buildTargetsForSelection(clients, env, requiredTargets, sourceRef);
      /* unchanged through the try/catch */
      recordAudit({
        env: env.key,
        action: auditAction,
        ok: false,
        images: auditImages,
        ...(built.gitSha ? { gitSha: built.gitSha } : {}),
        ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}),
        detail: `threw: ${(e as Error).message}`,
      });
      /* etc — mirror the same addition in the success buildDeployAuditRecord call */
```

- [ ] **Step 3: Update `deployDryRun`/`buildDryRun` in `src/commands/dry-run.ts`** to accept `sourceRef: SourceRef` instead of `repoOverride: string | undefined`, calling `materializeSourceRef(sourceRef)` + `gitSha(root)` in place of `repoRoot(repoOverride)` + `gitSha(root)`, and printing the ref label:

```typescript
import { materializeSourceRef, type SourceRef } from '../build/source-ref.js';

export async function deployDryRun(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
  plan: { deployBackend: boolean; runMigrate: boolean },
  options: { allowContractMigrations?: boolean } = {},
): Promise<void> {
  const root = await materializeSourceRef(sourceRef);
  assertAppRepo(root);
  const sha = gitSha(root);
  const targets = buildTargets(env);
  const wouldBuild = [ /* unchanged */ ];

  const lines: string[] = [
    `source ref  ${sourceRefLabel(sourceRef)}`,
    `repo        ${root}`,
    `git sha     ${sha}`,
    `would build ${wouldBuild.join(' + ')} → push to ${env.ecr.registry}`,
  ];
  /* rest unchanged, replacing repoOverride with sourceRef in the
     scanCandidateMigrations(clients, env, sourceRef, ...) call below */
```

Add a small exported label helper (used by both `dry-run.ts` and `index.ts`'s audit wiring) in `src/build/source-ref.ts`:

```typescript
/** Human-readable label for logs/audit — every SourceRef already carries one
 * except 'local', which has a path instead. */
export function sourceRefLabel(ref: SourceRef): string {
  return ref.kind === 'local' ? `local:${ref.path}` : ref.label;
}
```

- [ ] **Step 4: Update `confirmMigrationSafety`/`scanCandidateMigrations` in `src/commands/migration-safety.ts`** to accept `sourceRef: SourceRef` instead of `repoOverride: string | undefined`:

```typescript
import { materializeSourceRef, type SourceRef } from '../build/source-ref.js';

export async function confirmMigrationSafety(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
  options: MigrationSafetyOptions,
): Promise<MigrationSafetyResult> {
  const result = await scanCandidateMigrations(clients, env, sourceRef);
  return decideMigrationSafety(result, options, interactiveContractConfirm);
}

export async function scanCandidateMigrations(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
): Promise<MigrationSafetyResult> {
  const root = await materializeSourceRef(sourceRef);
  assertAppRepo(root);
  /* rest unchanged */
```

- [ ] **Step 5: Add `sourceRefLabel?: string` to `AuditRecord` in `src/audit.ts`**, alongside the existing `gitSha?: string` field, and thread it through `buildDeployAuditRecord`'s args/return the same way `gitSha` already is (mirror the existing `...(args.gitSha ? { gitSha: args.gitSha } : {})` pattern exactly).

- [ ] **Step 6: Update every test file that calls the changed functions** (`deployDryRun`, `buildDryRun`, `confirmMigrationSafety`, `scanCandidateMigrations`, `buildDeployAuditRecord`) to pass a `SourceRef` (typically `{ kind: 'local', path: someTestPath }`) instead of a `repoOverride` string.

Run: `grep -rln "deployDryRun\|buildDryRun\|confirmMigrationSafety\|scanCandidateMigrations\|buildDeployAuditRecord" tests/`

Update each match.

- [ ] **Step 7: Run full test suite + typecheck + lint**

Run: `npm test && npm run test:typecheck && npm run lint`
Expected: PASS, no errors

- [ ] **Step 8: Update `printHelp()` in `index.ts`** to document `--ref` (see Task 6's note) and update `README.md`'s `--repo` line context if it references dry-run/deploy help text directly (check `grep -n "repo PATH" README.md`).

- [ ] **Step 9: Commit**

```bash
git add src/index.ts src/commands/dry-run.ts src/commands/migration-safety.ts src/audit.ts tests/
git commit -m "feat(index): resolve and thread SourceRef through build/deploy/migrate"
```

---

### Task 9: Manual verification against the real managed clone

**Files:** none (verification only)

- [ ] **Step 1:** Confirm `UNITSYNC_READ_TOKEN` is set in the shell:

Run: `test -n "$UNITSYNC_READ_TOKEN" && echo "set" || echo "MISSING"`
Expected: `set` (if missing, get the token value from the user before proceeding — do not fabricate or skip this check)

- [ ] **Step 2:** Run `uct build --ref develop --targets backend --dry-run --env staging` (real CLI, real managed clone, dry-run so nothing pushes)

Expected: prints `source ref  develop (tip)`, a real resolved repo path under `~/.uct/worktrees/<sha>`, and a real git sha — confirms the managed clone cloned/fetched successfully end to end.

- [ ] **Step 3:** Run `uct build --ref latest --targets backend --dry-run --env staging`

Expected: resolves to the actual highest semver tag in `sandjaie/UnitSync`, printed in the dry-run output.

- [ ] **Step 4:** Run `uct build` with no flags, interactively, and Ctrl-C out at the new source-ref picker to visually confirm the picker's option list, grouping hints, and ordering match the design (develop tip + recent commits, release tags with "latest" hinted, branches, custom, local).

- [ ] **Step 5:** Report results back to the user before proceeding to docs — if any step fails, stop and debug rather than continuing to Task 10.

---

### Task 10: Update README, HANDOFF, and write the How-To-Use guide

**Files:**
- Modify: `README.md`
- Modify: `docs/HANDOFF.md`
- Create: `docs/HOW-TO-USE.md`

- [ ] **Step 1: Update `README.md`**

Near the existing `--repo` documentation (`README.md:52-55`), add:

```markdown
uct <action> --env staging --ref develop        # tip of unitsync-core develop
uct <action> --env staging --ref latest         # highest semver release tag
uct <action> --env staging --ref v1.4.2         # exact tag, branch, or commit sha
uct <action> --env staging --repo /path/to/unitsync   # local working copy, as-is (no fetch)
```

```markdown
`--ref` selects which unitsync-core git ref to build from (`develop`, `latest`,
or an exact tag/branch/sha), fetched via a managed read-only clone
(`~/.uct/unitsync-source.git`, authenticated with `UNITSYNC_READ_TOKEN`).
`--repo` (or `UNITSYNC_REPO`) bypasses this entirely and builds a local path
as-is; `--ref` and `--repo` are mutually exclusive. Omitting both in
interactive mode shows a picker; `--ci` mode defaults to `develop`.
```

- [ ] **Step 2: Update `docs/HANDOFF.md`** near its existing `~/dev/unitsync` mention (line 39):

```markdown
- **Source-ref selection**: `--ref develop|latest|<tag>|<branch>|<sha>` builds
  from a managed read-only clone of unitsync-core (`~/.uct/unitsync-source.git`,
  fetched via `UNITSYNC_READ_TOKEN`), independent of `~/dev/unitsync`.
  `--repo`/`UNITSYNC_REPO` still mean "build this local path as-is" and need no
  token. See `docs/HOW-TO-USE.md`.
```

- [ ] **Step 3: Write `docs/HOW-TO-USE.md`**

Structure (operator-facing, task-oriented, not a repeat of HANDOFF.md's engineering-handoff framing):

```markdown
# How to Use uct

Operator guide for the UnitSync Control Tower CLI. For architecture and
in-progress engineering context, see `docs/HANDOFF.md`.

## Setup

- `cd ~/dev/unitsync-control-tower && npm install`
- AWS SSO login for the profile the target environment uses (`uct doctor` checks this)
- `export UNITSYNC_READ_TOKEN=<read-only PAT>` — required for `--ref`
  selection (not required if you always pass `--repo`)

## Everyday use: the interactive cockpit

Run `uct` with no arguments. It walks you through:
1. **Action** — deploy, migrate, build, status, logs, doctor, rollback, prune
2. **Source ref** (build/deploy/migrate only) — which unitsync-core commit to
   build: current develop, a recent develop commit, a release tag, a branch,
   a typed-in tag/branch/sha, or your local `~/dev/unitsync` working copy as-is
3. **Targets/plan** — which images to build, or what to deploy
4. **Confirmation** — a live-environment write always asks before mutating

## Choosing a source ref

| You want | Pick in the wizard | Or pass |
|---|---|---|
| Tip of develop | "develop (tip)" | `--ref develop` |
| A specific recent develop commit | one of the listed develop commits | `--ref <sha>` |
| The newest release | "vX.Y.Z (latest)" | `--ref latest` |
| A specific release | the tag in the list | `--ref v1.4.2` |
| A feature branch | the branch in the list | `--ref feature/foo` |
| Your exact local checkout, uncommitted changes included | "local working copy" | `--repo ~/dev/unitsync` |

`--ref` and `--repo` cannot be combined. In `--ci` mode, omitting `--ref`
defaults to `develop` with no prompt.

## Common commands

```
uct build --env staging --ref latest --targets backend,flyway
uct deploy --env staging --ref develop
uct deploy --env staging --ref v1.4.2 --dry-run
uct migrate --env staging --ref develop
uct status --env staging --json
uct rollback --env staging
uct prune --env staging --keep 20
```

## Dry runs

Add `--dry-run` to `build`/`deploy`/`migrate`/`rollback`/`prune` to preview
without mutating anything — including the resolved source ref, git sha, and
what would be built/pushed/deregistered.

## Where things live

- Managed unitsync-core clone: `~/.uct/unitsync-source.git`
- Per-ref worktrees: `~/.uct/worktrees/<sha>`
- Audit log: `~/.uct/audit.log` (one JSON line per deploy/migrate/rollback/prune run)

## Troubleshooting

- `UNITSYNC_READ_TOKEN is not set` — export the token, or use `--repo` instead.
- `'<ref>' is not a known unitsync-core ref` — the error lists known tags/branches; check for typos.
- `uct doctor` — run this first for any AWS/credential issue.
```

- [ ] **Step 4: Commit**

```bash
git add README.md docs/HANDOFF.md docs/HOW-TO-USE.md
git commit -m "docs: document --ref source selection and add How-To-Use guide"
```

---

## Self-Review Notes

- **Spec coverage:** managed clone (Task 1), ref listing/resolution incl. semver "latest" (Task 2), worktree materialization (Task 3), tag scheme generalization (Task 4), build command wiring (Task 5), CLI flag + mutual exclusion (Task 6), interactive picker with grouping + custom follow-up (Task 7), full index.ts/dry-run/migration-safety/audit wiring + env visibility (Task 8), manual verification (Task 9), docs + How-To-Use guide (Task 10). All design sections have a task.
- **Known sequencing wrinkle:** Task 4 leaves `build.ts` typecheck-broken until Task 5 (called out explicitly in Task 4's Step 6) — an implementer following subagent-driven-development should treat Tasks 4+5 as a tightly coupled pair and may squash their commits if the execution skill enforces a green-build-per-commit rule.
- **Type consistency check:** `SourceRef` (Task 1) → `TaggableRef` (Task 4, deliberately a narrower/different type, mapped via `taggableRefOf` in Task 5) → `SourceRefRequest` (Task 3, the pre-resolution input) — three related-but-distinct types by design; verified their field names stay consistent (`kind`, `tag`, `name`, `value`, `sha`, `label`) across every task that references them.

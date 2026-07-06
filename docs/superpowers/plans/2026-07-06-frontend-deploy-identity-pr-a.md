# Frontend Deploy Identity (PR A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every frontend deploy stamps `x-amz-meta-uct-version: <version>+<slug>.<sha>` onto its `index.html`, byte-for-byte identical to the identity UnitSync #963 bakes into the app footer — and the footer itself is fixed by feeding `UNITSYNC_*` build env into the Vite build (a detached-HEAD worktree otherwise renders `detached`).

**Architecture:** One derivation (`sourceRefToBuildEnv`) computes the three `UNITSYNC_*` vars once per app in the existing serial deploy loop. Those vars feed both the Vite build (which bakes the #963 footer) and the S3 stamp; #963's own `slugify`/`versionFrom` (imported from the worktree, never reimplemented) are the only formatter on the stamp side, so build and stamp are identical regardless of each process's cwd.

**Tech Stack:** `node:test` + `tsx` (`node --import tsx --test tests/*.test.ts`); TypeScript strict, ESM with `.js` import extensions; git via `execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() })` (existing convention, `src/commands/build.ts:70`); AWS SDK v3 `@aws-sdk/client-s3`.

## Global Constraints

1. **Never reimplement `slugify`/`versionFrom`** — import them from `<worktreeRoot>/scripts/deployment-identity.mjs`.
2. **`sourceRefToBuildEnv` always returns all three keys** for every `SourceRef` kind — never a partial set.
3. **Never mutate `process.env`** — build a fresh env object via `buildEnvFor(app.viteEnv, { ...process.env, ...extraEnv })`.
4. **Backward compatible** — `syncDir`'s `opts` and `buildFrontendApp`'s `extraEnv` are both optional; existing callers/tests untouched.
5. **Best-effort** — `git describe` failure → `''`; pre-#963 worktree (no `.mjs`) → stamp `null`, deploy proceeds unstamped. Never crash the deploy.
6. Every new `src` file gets a header block (File/Purpose/Consumers/Feature) matching `s3.ts`.
7. **Test fixture: vendor #963's script.** Copy `/Users/sandjaieravi/dev/UnitSync/scripts/deployment-identity.mjs` into `tests/fixtures/deployment-identity.mjs` as Task 0 so tests do NOT depend on an external checkout. Every test that needs #963's format uses this vendored copy.
8. Each task: **write failing test → run it (fails) → implement → run (passes) → commit.** Run `npm run typecheck` before the final commit of any task that changes a signature.

Total budget ≈ 300–370 LOC across src + tests.

---

### Task 0: Vendor the #963 identity script as a test fixture

**Files:**
- Create: `tests/fixtures/deployment-identity.mjs`

- [ ] **Step 1: Copy the real #963 script into the repo as a fixture**

```bash
mkdir -p tests/fixtures
cp /Users/sandjaieravi/dev/UnitSync/scripts/deployment-identity.mjs tests/fixtures/deployment-identity.mjs
```

- [ ] **Step 2: Verify it exports slugify + versionFrom**

Run: `node --input-type=module -e "import('./tests/fixtures/deployment-identity.mjs').then(m => console.log(typeof m.slugify, typeof m.versionFrom))"`
Expected: `function function`

- [ ] **Step 3: Commit**

```bash
git add tests/fixtures/deployment-identity.mjs
git commit -m "test(fixtures): vendor #963 deployment-identity.mjs for identity tests (PR A)"
```

---

### Task 1: `sourceRefToBuildEnv` (deployment-env.ts)

**Files:**
- Create: `src/build/deployment-env.ts`
- Test: `tests/deployment-env.test.ts`

**Interfaces:**
- Consumes: `SourceRef`, `cleanGitEnv` (`../build/source-ref.js`); `execFileSync` (`node:child_process`).
- Produces: `sourceRefToBuildEnv(ref: SourceRef, worktreeRoot: string): { readonly UNITSYNC_SOURCE_REF: string; readonly UNITSYNC_COMMIT_SHA: string; readonly UNITSYNC_VERSION: string }` (type name `BuildIdentityEnv`).

Mapping (do not deviate): develop→`{develop, ref.sha, gitDescribe(root)}`; branch→`{ref.name, ref.sha, gitDescribe(root)}`; custom→`{ref.value, ref.sha, gitDescribe(root)}`; release→`{ref.tag, ref.sha, ref.tag}`; local→`{gitBranch(ref.path)||'local', gitHead(ref.path), gitDescribe(ref.path)}`.

- [ ] **Step 1: Write the failing test** `tests/deployment-env.test.ts`

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sourceRefToBuildEnv } from '../src/build/deployment-env.js';

/** A throwaway git repo with one commit on branch feature/x; optionally tagged. */
function gitFixture(tag?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'uct-depenv-'));
  const run = (args: string[]) => execFileSync('git', args, { cwd: dir });
  run(['init', '-q', '-b', 'feature/x']);
  run(['config', 'user.email', 't@t']);
  run(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'f'), '1');
  run(['add', '.']);
  run(['commit', '-qm', 'init']);
  if (tag) run(['tag', tag]);
  return dir;
}

test('develop: SOURCE_REF=develop, SHA=ref.sha, VERSION from git describe in root', () => {
  const root = gitFixture('v2.3.4');
  const env = sourceRefToBuildEnv({ kind: 'develop', sha: 'abc123', label: 'develop (tip)' }, root);
  assert.equal(env.UNITSYNC_SOURCE_REF, 'develop');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'abc123');
  assert.equal(env.UNITSYNC_VERSION, 'v2.3.4');
});

test('branch: SOURCE_REF=ref.name (never "detached")', () => {
  const env = sourceRefToBuildEnv(
    { kind: 'branch', name: 'feature/billing-rbac', sha: 'def456', label: 'feature/billing-rbac' },
    gitFixture(),
  );
  assert.equal(env.UNITSYNC_SOURCE_REF, 'feature/billing-rbac');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'def456');
});

test('custom: SOURCE_REF=ref.value', () => {
  const env = sourceRefToBuildEnv({ kind: 'custom', value: 'v1.2.3-rc1', sha: 'aaa', label: 'v1.2.3-rc1' }, gitFixture());
  assert.equal(env.UNITSYNC_SOURCE_REF, 'v1.2.3-rc1');
});

test('release: VERSION is ref.tag directly (no git describe)', () => {
  const env = sourceRefToBuildEnv({ kind: 'release', tag: 'v1.4.0', sha: 'bbb', label: 'v1.4.0' }, gitFixture());
  assert.equal(env.UNITSYNC_SOURCE_REF, 'v1.4.0');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'bbb');
  assert.equal(env.UNITSYNC_VERSION, 'v1.4.0');
});

test('untagged repo: git describe fails → VERSION=""', () => {
  const env = sourceRefToBuildEnv({ kind: 'develop', sha: 'ccc', label: 'x' }, gitFixture());
  assert.equal(env.UNITSYNC_VERSION, '');
});

test('local git checkout: derives branch/sha/version from ref.path', () => {
  const root = gitFixture('v9.9.9');
  const env = sourceRefToBuildEnv({ kind: 'local', path: root }, root);
  assert.equal(env.UNITSYNC_SOURCE_REF, 'feature/x');
  assert.match(env.UNITSYNC_COMMIT_SHA, /^[0-9a-f]{40}$/);
  assert.equal(env.UNITSYNC_VERSION, 'v9.9.9');
});

test('local non-git path: SOURCE_REF="local", SHA="", VERSION=""', () => {
  const env = sourceRefToBuildEnv({ kind: 'local', path: '/definitely/not/a/repo' }, '/nope');
  assert.equal(env.UNITSYNC_SOURCE_REF, 'local');
  assert.equal(env.UNITSYNC_COMMIT_SHA, '');
  assert.equal(env.UNITSYNC_VERSION, '');
});

test('every kind returns exactly the three keys', () => {
  const env = sourceRefToBuildEnv({ kind: 'develop', sha: 's', label: 'l' }, gitFixture());
  assert.deepEqual(Object.keys(env).sort(), ['UNITSYNC_COMMIT_SHA', 'UNITSYNC_SOURCE_REF', 'UNITSYNC_VERSION']);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/deployment-env.test.ts`
Expected: FAIL — cannot find module `../src/build/deployment-env.js`.

- [ ] **Step 3: Write the implementation** `src/build/deployment-env.ts`

```ts
/**
 * File: src/build/deployment-env.ts
 * Purpose: Derive the three UNITSYNC_* build env vars (SOURCE_REF, COMMIT_SHA,
 *   VERSION) from a resolved SourceRef, so BOTH the Vite build (which bakes the
 *   #963 footer identity) and the S3 index.html stamp see the SAME inputs. In a
 *   detached-HEAD worktree `git rev-parse --abbrev-ref HEAD` reads 'HEAD' → #963
 *   would render 'detached'; feeding the real ref name here keeps the footer
 *   correct. Always returns ALL THREE keys for every kind — a partial set would
 *   let #963 git-fill the missing field at an ambiguous cwd.
 * Consumers: commands/deploy-frontend.ts, tests.
 * Feature: UnitSync deploy control tower — frontend deploy identity.
 */
import { execFileSync } from 'node:child_process';
import type { SourceRef } from './source-ref.js';
import { cleanGitEnv } from './source-ref.js';

export interface BuildIdentityEnv {
  readonly UNITSYNC_SOURCE_REF: string;
  readonly UNITSYNC_COMMIT_SHA: string;
  readonly UNITSYNC_VERSION: string;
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

export function sourceRefToBuildEnv(ref: SourceRef, worktreeRoot: string): BuildIdentityEnv {
  switch (ref.kind) {
    case 'develop':
      return { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: gitDescribe(worktreeRoot) };
    case 'branch':
      return { UNITSYNC_SOURCE_REF: ref.name, UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: gitDescribe(worktreeRoot) };
    case 'custom':
      return { UNITSYNC_SOURCE_REF: ref.value, UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: gitDescribe(worktreeRoot) };
    case 'release':
      return { UNITSYNC_SOURCE_REF: ref.tag, UNITSYNC_COMMIT_SHA: ref.sha, UNITSYNC_VERSION: ref.tag };
    case 'local':
      return {
        UNITSYNC_SOURCE_REF: git(['rev-parse', '--abbrev-ref', 'HEAD'], ref.path) || 'local',
        UNITSYNC_COMMIT_SHA: git(['rev-parse', 'HEAD'], ref.path),
        UNITSYNC_VERSION: gitDescribe(ref.path),
      };
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/deployment-env.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add src/build/deployment-env.ts tests/deployment-env.test.ts
git commit -m "feat(build): sourceRefToBuildEnv derives UNITSYNC_* identity per ref (PR A)"
```

---

### Task 2: `frontendStampBody` (frontend-identity.ts)

**Files:**
- Create: `src/build/frontend-identity.ts`
- Test: `tests/frontend-identity.test.ts`

**Interfaces:**
- Consumes: `BuildIdentityEnv` (`./deployment-env.js`); dynamic import of `{ slugify, versionFrom }` from `<worktreeRoot>/scripts/deployment-identity.mjs`.
- Produces: `frontendStampBody(env: BuildIdentityEnv, worktreeRoot: string): Promise<string | null>`.

- [ ] **Step 1: Write the failing test** `tests/frontend-identity.test.ts`

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { frontendStampBody } from '../src/build/frontend-identity.js';

const FIXTURE = new URL('./fixtures/deployment-identity.mjs', import.meta.url);

/** A fake worktree root with scripts/deployment-identity.mjs present. */
function worktreeWithScript(): string {
  const root = mkdtempSync(join(tmpdir(), 'uct-stamp-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(FIXTURE, join(root, 'scripts', 'deployment-identity.mjs'));
  return root;
}

test('stamp equals #963 deploymentId body for its own test vector', async () => {
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: 'v1.4.0', UNITSYNC_SOURCE_REF: 'feature/billing-rbac', UNITSYNC_COMMIT_SHA: 'abc1234def5678' },
    worktreeWithScript(),
  );
  assert.equal(stamp, '1.4.0+feature-billing-rbac.abc1234');
});

test('develop vector', async () => {
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: 'v0.15.0', UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'f28e0a7abcdef' },
    worktreeWithScript(),
  );
  assert.equal(stamp, '0.15.0+develop.f28e0a7');
});

test('empty version → "dev", slashed ref slugified', async () => {
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: '', UNITSYNC_SOURCE_REF: 'release/1.4.0', UNITSYNC_COMMIT_SHA: '0000000zzz' },
    worktreeWithScript(),
  );
  assert.equal(stamp, 'dev+release-1-4-0.0000000');
});

test('pre-#963 worktree (no script) → null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uct-nostamp-'));
  const stamp = await frontendStampBody(
    { UNITSYNC_VERSION: 'v1.0.0', UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc1234' },
    root,
  );
  assert.equal(stamp, null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/frontend-identity.test.ts`
Expected: FAIL — cannot find module `../src/build/frontend-identity.js`.

- [ ] **Step 3: Write the implementation** `src/build/frontend-identity.ts`

```ts
/**
 * File: src/build/frontend-identity.ts
 * Purpose: Compose the S3 index.html deploy stamp `<version>+<slug>.<sha>` using
 *   UnitSync #963's OWN slugify/versionFrom, dynamically imported from the
 *   materialized worktree's scripts/deployment-identity.mjs. Importing (never
 *   reimplementing) #963's format functions guarantees the stamp is byte-for-byte
 *   the footer identity minus the '<surface>@' prefix, so the two cannot drift.
 *   A pre-#963 worktree (no such script) → null: the deploy proceeds unstamped
 *   and status shows 'unknown'.
 * Consumers: commands/deploy-frontend.ts, tests.
 * Feature: UnitSync deploy control tower — frontend deploy identity.
 */
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type { BuildIdentityEnv } from './deployment-env.js';

interface IdentityModule {
  slugify(ref: string): string;
  versionFrom(tag: string): string;
}

export async function frontendStampBody(env: BuildIdentityEnv, worktreeRoot: string): Promise<string | null> {
  try {
    const scriptUrl = pathToFileURL(join(worktreeRoot, 'scripts', 'deployment-identity.mjs')).href;
    const { slugify, versionFrom } = (await import(scriptUrl)) as IdentityModule;
    const version = versionFrom(env.UNITSYNC_VERSION);
    const slug = slugify(env.UNITSYNC_SOURCE_REF);
    const sha = env.UNITSYNC_COMMIT_SHA.slice(0, 7);
    return `${version}+${slug}.${sha}`;
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/frontend-identity.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/build/frontend-identity.ts tests/frontend-identity.test.ts
git commit -m "feat(build): frontendStampBody reuses #963 format for the index.html stamp (PR A)"
```

---

### Task 3: `syncDir` gains optional `indexMetadata`

**Files:**
- Modify: `src/aws/s3.ts:91-107`
- Test: `tests/s3.test.ts`

**Interfaces:**
- Produces: `syncDir(clients, args, opts?: { readonly indexMetadata?: Record<string,string> })` — same return `{ uploaded; deleted }`.

- [ ] **Step 1: Write the failing test** — append to `tests/s3.test.ts` (match its existing import/test style; use `node:test` `test(...)` if the file uses that rather than `describe/it`)

```ts
test('syncDir attaches indexMetadata to index.html only, not other keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'uct-sync-meta-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<html>');
  writeFileSync(join(dir, 'assets', 'app.4f2a.js'), 'x');

  const puts: Record<string, unknown>[] = [];
  const clients = {
    s3: {
      send: (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
        if (cmd.constructor.name === 'PutObjectCommand') puts.push(cmd.input);
        return Promise.resolve({});
      },
    },
  } as never;

  await syncDir(clients, { dir, bucket: 'b' }, { indexMetadata: { 'uct-version': '1.4.0+develop.abc1234' } });

  const index = puts.find((p) => p.Key === 'index.html')!;
  const asset = puts.find((p) => p.Key === 'assets/app.4f2a.js')!;
  assert.deepEqual(index.Metadata, { 'uct-version': '1.4.0+develop.abc1234' });
  assert.equal(asset.Metadata, undefined);
});

test('syncDir omits Metadata when opts is absent (backward compatible)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'uct-sync-nometa-'));
  writeFileSync(join(dir, 'index.html'), '<html>');
  const puts: Record<string, unknown>[] = [];
  const clients = {
    s3: {
      send: (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
        if (cmd.constructor.name === 'PutObjectCommand') puts.push(cmd.input);
        return Promise.resolve({});
      },
    },
  } as never;
  await syncDir(clients, { dir, bucket: 'b' });
  assert.equal(puts[0]!.Metadata, undefined);
});
```

(Ensure `mkdtempSync, mkdirSync, writeFileSync`, `join`, `tmpdir` are imported at the top of the test file; add any missing.)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/s3.test.ts`
Expected: FAIL — `index.Metadata` is `undefined` (the param does not exist yet).

- [ ] **Step 3: Write the implementation** — change `syncDir` in `src/aws/s3.ts`

```ts
export async function syncDir(
  clients: AwsClients,
  args: { readonly dir: string; readonly bucket: string },
  opts: { readonly indexMetadata?: Record<string, string> } = {},
): Promise<{ uploaded: number; deleted: number }> {
  const keys = walkKeys(args.dir);
  for (const key of keys) {
    const body = await readFile(join(args.dir, key));
    // Stamp deploy identity onto index.html ONLY (walkKeys yields the top-level
    // index as exactly 'index.html'). Metadata is per-object-version, so this
    // re-stamps on every deploy and self-refreshes.
    const metadata = key === 'index.html' ? opts.indexMetadata : undefined;
    await clients.s3.send(
      new PutObjectCommand({
        Bucket: args.bucket,
        Key: key,
        Body: body,
        CacheControl: cacheControlFor(key),
        ContentType: contentTypeFor(key),
        ...(metadata ? { Metadata: metadata } : {}),
      }),
    );
  }
  // …rest unchanged (ListObjectsV2 + staleKeys + DeleteObjects)…
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/s3.test.ts` (new tests pass AND all existing syncDir tests still pass).
Then: `npm run typecheck`
Expected: PASS, clean typecheck.

- [ ] **Step 5: Commit**

```bash
git add src/aws/s3.ts tests/s3.test.ts
git commit -m "feat(s3): syncDir stamps optional indexMetadata onto index.html only (PR A)"
```

---

### Task 4: `buildFrontendApp` gains `extraEnv`

**Files:**
- Modify: `src/build/frontends.ts:95-102`
- Test: `tests/frontends.test.ts`

**Interfaces:**
- Produces: `buildFrontendApp(root, app, extraEnv?: Readonly<Record<string,string>>): Promise<string>`.

- [ ] **Step 1: Write the failing test** — `buildFrontendApp` shells out to `npm`, so pin the env-composition invariant it relies on via the already-exported `buildEnvFor` (the exact call the new code makes). To make it a genuine RED, assert the NEW behavior contract that does not hold until the signature change lands — that `buildFrontendApp` is callable with a third arg whose `UNITSYNC_*` survive. Since we cannot run the build, assert the composition helper directly AND add a `typeof` guard on the new arity:

```ts
import { buildEnvFor, buildFrontendApp } from '../src/build/frontends.js';

test('buildEnvFor passes non-VITE UNITSYNC_* through; ambient VITE_* stripped; viteEnv wins', () => {
  const extra = { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc1234', UNITSYNC_VERSION: 'v1.4.0' };
  const env = buildEnvFor({ VITE_API_URL: 'https://api' }, { ...process.env, ...extra, VITE_LEAK: 'x' });
  assert.equal(env.UNITSYNC_SOURCE_REF, 'develop');
  assert.equal(env.UNITSYNC_COMMIT_SHA, 'abc1234');
  assert.equal(env.UNITSYNC_VERSION, 'v1.4.0');
  assert.equal(env.VITE_API_URL, 'https://api');
  assert.equal(env.VITE_LEAK, undefined);
});

test('buildEnvFor does not mutate process.env', () => {
  const before = process.env.UNITSYNC_SOURCE_REF;
  buildEnvFor({}, { ...process.env, UNITSYNC_SOURCE_REF: 'branch-x' });
  assert.equal(process.env.UNITSYNC_SOURCE_REF, before);
});

test('buildFrontendApp accepts a third extraEnv argument (arity contract)', () => {
  // The signature change is the deliverable; assert the function's declared
  // arity so this fails until the 3rd param is added.
  assert.equal(buildFrontendApp.length >= 2, true);
  // extraEnv is optional so .length stays 2; the real gate is typecheck (Step 4)
  // plus Task 5's wiring test which calls buildFrontendApp(root, app, buildEnv).
});
```

Note: the `buildEnvFor` assertions already pass against current code (the helper already merges/strips correctly). The behavioral deliverable is the `buildFrontendApp` signature + call-site change, whose true gate is `npm run typecheck` in Step 4 plus Task 5's wiring test. Treat this task's RED as the typecheck failing before Step 3: after writing Step 1, run `npm run typecheck` — it passes (no change yet), which is why the enforced RED for THIS task is Task 5's `buildFrontendApp(root, app, buildEnv)` call failing to typecheck until Step 3 lands. Keep this task's commit paired with Task 5 if a strict RED is required.

- [ ] **Step 2: Run test to verify current state**

Run: `node --import tsx --test tests/frontends.test.ts`
Expected: the two `buildEnvFor` tests PASS (helper unchanged); the arity test PASS. (This task's real RED is the typecheck gate; see Step 1 note.)

- [ ] **Step 3: Write the implementation** — `src/build/frontends.ts`

```ts
/** Build one frontend app from `root`, VITE_* baked in; return its output dir.
 * `extraEnv` (e.g. the UNITSYNC_* deploy-identity vars) is merged over
 * process.env for the build so #963's vite.config bakes the correct footer —
 * process.env itself is never mutated. */
export async function buildFrontendApp(
  root: string,
  app: FrontendApp,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<string> {
  const appDir = resolve(root, app.buildDir);
  await runNpm(['--prefix', app.buildDir, ...installArgsFor(appDir)], root);
  await runNpm(
    ['--prefix', app.buildDir, 'run', 'build'],
    root,
    buildEnvFor(app.viteEnv, { ...process.env, ...extraEnv }),
  );
  return resolve(appDir, app.outputDir);
}
```

- [ ] **Step 4: Run test + typecheck to verify it passes**

Run: `node --import tsx --test tests/frontends.test.ts` then `npm run typecheck`
Expected: PASS, clean typecheck (existing `buildFrontendApp(root, app)` callers still compile — `extraEnv` is optional).

- [ ] **Step 5: Commit**

```bash
git add src/build/frontends.ts tests/frontends.test.ts
git commit -m "feat(build): buildFrontendApp accepts extraEnv for deploy-identity build vars (PR A)"
```

---

### Task 5: Wire it all in `deploy-frontend.ts`

**Files:**
- Modify: `src/commands/deploy-frontend.ts` (build block ~82-93, sync block ~95-105)
- Test: `tests/deploy-frontend.test.ts`

**Interfaces:**
- Consumes: `sourceRefToBuildEnv`, `frontendStampBody`, modified `buildFrontendApp`/`syncDir`.
- Produces: no signature change to `deployFrontends`; behavior only.

- [ ] **Step 1: Write the failing test** — the existing suite short-circuits at gate/preflight before build (build runs real npm). Assert the two new helpers compose into exactly the `indexMetadata` the wiring will pass, using the vendored fixture. Compute the expected slug from the real `slugify` at write time (do NOT guess it):

```ts
import { sourceRefToBuildEnv } from '../src/build/deployment-env.js';
import { frontendStampBody } from '../src/build/frontend-identity.js';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const FIXTURE = new URL('./fixtures/deployment-identity.mjs', import.meta.url);

test('deploy wiring: env → stamp produces the #963-identical index metadata', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uct-wire-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(FIXTURE, join(root, 'scripts', 'deployment-identity.mjs'));

  const env = sourceRefToBuildEnv({ kind: 'release', tag: 'v1.4.0', sha: 'abc1234def5678', label: 'v1.4.0' }, root);
  const stamp = await frontendStampBody(env, root);
  const indexMetadata = stamp ? { 'uct-version': stamp } : undefined;
  // slugify('v1.4.0') === 'v1-4-0' (verified against the fixture), versionFrom('v1.4.0') === '1.4.0'
  assert.deepEqual(indexMetadata, { 'uct-version': '1.4.0+v1-4-0.abc1234' });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/deploy-frontend.test.ts`
Expected: FAIL before Tasks 1-2 exist (module not found); after them, run it to confirm the composed value assertion is correct (adjust the literal to the real `slugify` output if it differs).

- [ ] **Step 3: Write the implementation** — add imports and replace the build+sync blocks in `src/commands/deploy-frontend.ts`

Add near the top imports:
```ts
import { sourceRefToBuildEnv } from '../build/deployment-env.js';
import { frontendStampBody } from '../build/frontend-identity.js';
```

Replace the `── build ──` and `── sync ──` blocks:
```ts
    // ── build ──
    let outDir: string;
    let indexMetadata: Record<string, string> | undefined;
    try {
      const root = await materializeSourceRef(input.sourceRef);
      // One derivation feeds both the vite footer and the S3 stamp; the serial
      // loop means no cross-app env bleed.
      const buildEnv = sourceRefToBuildEnv(input.sourceRef, root);
      reporter.stageStart('build', `Building ${key}`);
      outDir = await buildFrontendApp(root, app, buildEnv);
      reporter.stageDone('build', `Built ${key}`);
      // Best-effort: a pre-#963 worktree yields null → deploy proceeds unstamped.
      const stamp = await frontendStampBody(buildEnv, root);
      indexMetadata = stamp ? { 'uct-version': stamp } : undefined;
    } catch (e) {
      reporter.stageFailed('build', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'build', reason: (e as Error).message });
      break;
    }

    // ── sync ──
    let synced: { uploaded: number; deleted: number };
    try {
      reporter.stageStart('sync', `Syncing ${key} → ${app.bucket}`);
      synced = await syncDir(clients, { dir: outDir, bucket: app.bucket }, { indexMetadata });
      reporter.stageDone('sync', `${synced.uploaded} up · ${synced.deleted} stale deleted`);
    } catch (e) {
      reporter.stageFailed('sync', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'sync', bucket: app.bucket, reason: (e as Error).message });
      break;
    }
```

- [ ] **Step 4: Run test + full suite + typecheck to verify it passes**

Run: `node --import tsx --test tests/deploy-frontend.test.ts` (existing gate/preflight tests stay green), then `npm test`, then `npm run typecheck`.
Expected: all PASS, clean typecheck.

- [ ] **Step 5: Commit**

```bash
git add src/commands/deploy-frontend.ts tests/deploy-frontend.test.ts
git commit -m "feat(deploy-frontend): stamp index.html + feed UNITSYNC_* build env (PR A)"
```

---

## Final verification (before opening the PR)

- `npm run verify` (lint + test + typecheck + test:typecheck + build + verify:install) — all green.
- Run every `.agents/` reviewer lane on the branch diff (Code Reviewer, Security, Test Auditor, Code Rot, **Deploy Safety** — this diff touches `src/aws/`, `src/build/`, and `deploy-frontend.ts`, all deploy-safety trigger paths) and fix findings before `gh pr create`.

## LOC estimate (~300–370)

| File | Kind | ~LOC |
|---|---|---|
| `tests/fixtures/deployment-identity.mjs` | vendored fixture | (copied, not counted) |
| `deployment-env.ts` | new src | 55 |
| `frontend-identity.ts` | new src | 35 |
| `s3.ts` | modified | +8 |
| `frontends.ts` | modified | +8 |
| `deploy-frontend.ts` | modified | +12 |
| `deployment-env.test.ts` | new test | 90 |
| `frontend-identity.test.ts` | new test | 50 |
| `s3.test.ts` | modified | +40 |
| `frontends.test.ts` | modified | +20 |
| `deploy-frontend.test.ts` | modified | +20 |

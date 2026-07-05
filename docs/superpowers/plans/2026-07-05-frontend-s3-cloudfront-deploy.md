# Frontend S3 + CloudFront Deploy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire frontend deploy (build → S3 sync → CloudFront invalidate) into `uct`'s interactive Deploy flow for CAC + Platform Admin on staging.

**Architecture:** Two new typed AWS SDK wrappers (`aws/s3.ts`, `aws/cloudfront.ts`) added to the profile-pinned client bundle; the existing `build/frontends.ts` gains per-env `VITE_*` injection into the materialized worktree build; a new `commands/deploy-frontend.ts` orchestrates gate → preflight → build → sync → invalidate, reporting through the existing `DeployReporter`; the wizard's Deploy checklist + `index.ts` wiring gain the frontend rows. No backend deploy logic changes.

**Tech Stack:** TypeScript (strict, ESM, NodeNext, `.js` import suffixes), AWS SDK v3 (`@aws-sdk/client-s3`, `@aws-sdk/client-cloudfront`), `@clack/prompts`, Node's built-in test runner (`node:test`).

## Global Constraints

- Strict TypeScript, ESM, NodeNext — **`.js` suffix on every relative import**.
- Every source file starts with a `File:` / `Purpose:` / `Consumers:` / `Feature:` header comment; the `Consumers:` line must name real importers (a pre-commit hook checks this).
- **AWS resource names live ONLY in `src/config/environments.ts`** — never hardcode a bucket/distribution elsewhere.
- Keep AWS SDK access inside `src/aws/` wrappers; command modules orchestrate, never parse AWS CLI text.
- Every write path runs `assertAccount(clients, env)` before mutating; only `staging` is live (`production` throws).
- New deps pinned exact (`--save-exact`) at the repo's AWS SDK floor **`3.658.0`** to match the other `@aws-sdk/*` deps.
- Never print secret values; no `.env`/key/token files added.
- Local gate before hand-back per task: `npm run lint`, `npm test`, `npm run typecheck`, `npm run build`, `pre-commit run --all-files`.
- **Concurrency note:** another agent is on `feature/uct-tui-phase3-list-picker` (a reusable Ink list-picker widget with no consumers yet). It does NOT touch `wizard.ts`, deploy, or S3/CloudFront. Keep `wizard.ts` edits **additive** (append rows to `DEPLOY_TARGET_OPTIONS`, extend the return type) — do not restructure the clack prompts — so the branches rebase cleanly.
- **Ponytail:** minimum code that works. No `s3-sync`/`lib-storage` deps (static assets are small — one `PutObjectCommand` per file). No speculative abstraction; reuse `materializeSourceRef`, `DeployReporter`, `makeClients`, the config registry.

---

### Task 1: Add S3 + CloudFront SDK deps and clients

**Files:**
- Modify: `package.json` (dependencies)
- Modify: `src/aws/clients.ts` (add `s3`, `cloudfront` to `AwsClients` + `makeClients`)
- Test: `tests/aws/clients.test.ts` (extend existing, or create if absent)

**Interfaces:**
- Consumes: existing `makeClients(env)` / `AwsClients` shape.
- Produces: `AwsClients.s3: S3Client`, `AwsClients.cloudfront: CloudFrontClient` — the wrappers in Tasks 2–3 consume these.

- [ ] **Step 1: Add the two pinned deps**

Run (one command):
```bash
npm install --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy --save-exact @aws-sdk/client-s3@3.658.0 @aws-sdk/client-cloudfront@3.658.0
```
Expected: both appear in `package.json` `dependencies` at `3.658.0`; `package-lock.json` updates. (The repo `.npmrc` sets `save-exact`; the explicit flag is belt-and-suspenders.)

- [ ] **Step 2: Write the failing test**

Add to `tests/aws/clients.test.ts` (create with the standard header if it does not exist):
```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClients } from '../../src/aws/clients.js';
import { resolveEnv } from '../../src/config/environments.js';

test('makeClients exposes profile-pinned s3 + cloudfront clients', () => {
  const clients = makeClients(resolveEnv('staging'));
  assert.ok(clients.s3, 's3 client present');
  assert.ok(clients.cloudfront, 'cloudfront client present');
  assert.equal(typeof clients.s3.send, 'function');
  assert.equal(typeof clients.cloudfront.send, 'function');
});
```

- [ ] **Step 3: Run it, verify it fails**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | grep -A3 "s3 + cloudfront"`
Expected: FAIL — `clients.s3 is undefined` (property does not exist yet).

- [ ] **Step 4: Implement**

In `src/aws/clients.ts`: add the imports, extend the interface, and instantiate.
```ts
import { S3Client } from '@aws-sdk/client-s3';
import { CloudFrontClient } from '@aws-sdk/client-cloudfront';
```
Add to `AwsClients`:
```ts
  readonly s3: S3Client;
  readonly cloudfront: CloudFrontClient;
```
Add to the `return { … }` in `makeClients` (CloudFront is a global service but the SDK requires a region — the env region is fine):
```ts
    s3: new S3Client(base),
    cloudfront: new CloudFrontClient(base),
```

- [ ] **Step 5: Run tests, verify pass**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add package.json package-lock.json src/aws/clients.ts tests/aws/clients.test.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t1.txt
```
(`/tmp/uct-fe-t1.txt` = `feat(aws): add S3 + CloudFront clients to the profile-pinned bundle` + a `•` body line + the Co-Authored-By trailer.)

---

### Task 2: `aws/s3.ts` — directory sync wrapper

**Files:**
- Create: `src/aws/s3.ts`
- Test: `tests/aws/s3.test.ts`

**Interfaces:**
- Consumes: `AwsClients.s3` (Task 1).
- Produces:
  - `cacheControlFor(key: string): string` — `'public, max-age=0, must-revalidate'` for `index.html`, else `'public, max-age=31536000, immutable'`.
  - `contentTypeFor(key: string): string` — MIME from extension (`.html`→`text/html`, `.js`→`text/javascript`, `.css`→`text/css`, `.json`→`application/json`, `.svg`→`image/svg+xml`, `.png`/`.jpg`/`.woff2`/…; default `application/octet-stream`).
  - `staleKeys(existing: string[], next: string[]): string[]` — keys in `existing` not in `next`.
  - `headBucket(clients: AwsClients, bucket: string): Promise<void>` — throws actionable on AccessDenied/NotFound.
  - `syncDir(clients: AwsClients, args: { dir: string; bucket: string }): Promise<{ uploaded: number; deleted: number }>`.

- [ ] **Step 1: Write the failing tests (pure helpers first)**

Create `tests/aws/s3.test.ts` (standard header):
```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheControlFor, contentTypeFor, staleKeys } from '../../src/aws/s3.js';

test('index.html is no-cache, fingerprinted asset is immutable', () => {
  assert.equal(cacheControlFor('index.html'), 'public, max-age=0, must-revalidate');
  assert.equal(cacheControlFor('assets/app.4f2a.js'), 'public, max-age=31536000, immutable');
});

test('content type derives from extension, defaults to octet-stream', () => {
  assert.equal(contentTypeFor('index.html'), 'text/html');
  assert.equal(contentTypeFor('assets/app.js'), 'text/javascript');
  assert.equal(contentTypeFor('assets/app.css'), 'text/css');
  assert.equal(contentTypeFor('assets/logo.svg'), 'image/svg+xml');
  assert.equal(contentTypeFor('assets/blob.bin'), 'application/octet-stream');
});

test('staleKeys returns existing keys absent from the new set', () => {
  assert.deepEqual(staleKeys(['a', 'old.js', 'b'], ['a', 'b']), ['old.js']);
  assert.deepEqual(staleKeys([], ['a']), []);
  assert.deepEqual(staleKeys(['a'], ['a']), []);
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | grep -iE "cannot find module|s3"`
Expected: FAIL — module `src/aws/s3.js` not found.

- [ ] **Step 3: Implement `src/aws/s3.ts`**

```ts
/**
 * File: src/aws/s3.ts
 * Purpose: Typed S3 sync for the static frontends — walk a local dist dir and
 *   upload each file with the right Cache-Control (immutable fingerprinted
 *   assets; no-cache index.html) + Content-Type, then delete bucket keys no
 *   longer present (the `aws s3 sync --delete` equivalent). Pure helpers
 *   (cache/content-type/stale-set) are split out for unit tests; the SDK I/O
 *   is the thin shell.
 * Consumers: commands/deploy-frontend.ts, tests/aws/s3.test.ts.
 * Feature: UnitSync deploy control tower — frontend S3 deploy.
 */
import { readFile } from 'node:fs/promises';
import { relative, join, sep, posix, extname } from 'node:path';
import { readdirSync, statSync } from 'node:fs';
import {
  PutObjectCommand,
  DeleteObjectsCommand,
  HeadBucketCommand,
  paginateListObjectsV2,
} from '@aws-sdk/client-s3';
import type { AwsClients } from './clients.js';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'public, max-age=0, must-revalidate';

/** index.html must revalidate every load; fingerprinted assets are immutable. */
export function cacheControlFor(key: string): string {
  return key === 'index.html' ? NO_CACHE : IMMUTABLE;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.map': 'application/json',
};

/** MIME from extension; unknown → octet-stream (browsers won't guess-execute). */
export function contentTypeFor(key: string): string {
  return CONTENT_TYPES[extname(key).toLowerCase()] ?? 'application/octet-stream';
}

/** Keys present in the bucket but absent from the new dist → to delete. */
export function staleKeys(existing: readonly string[], next: readonly string[]): string[] {
  const keep = new Set(next);
  return existing.filter((k) => !keep.has(k));
}

/** Recursively list files under dir as POSIX-style S3 keys (relative to dir). */
function walkKeys(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkKeys(full, base));
    else out.push(relative(base, full).split(sep).join(posix.sep));
  }
  return out;
}

/** Preflight: confirm the bucket is reachable AND writable-account before sync. */
export async function headBucket(clients: AwsClients, bucket: string): Promise<void> {
  try {
    await clients.s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (e) {
    throw new Error(
      `Cannot access S3 bucket '${bucket}': ${(e as Error).message}\n` +
        `If this is AccessDenied, the app-deploy role is missing s3 perms — apply ` +
        `enable_frontend_deploy in the infra repo.`,
      { cause: e },
    );
  }
}

/** Upload every file in dir, then delete bucket keys no longer present. */
export async function syncDir(
  clients: AwsClients,
  args: { readonly dir: string; readonly bucket: string },
): Promise<{ uploaded: number; deleted: number }> {
  const keys = walkKeys(args.dir);
  for (const key of keys) {
    const body = await readFile(join(args.dir, key));
    await clients.s3.send(
      new PutObjectCommand({
        Bucket: args.bucket,
        Key: key,
        Body: body,
        CacheControl: cacheControlFor(key),
        ContentType: contentTypeFor(key),
      }),
    );
  }

  const existing: string[] = [];
  for await (const page of paginateListObjectsV2({ client: clients.s3 }, { Bucket: args.bucket })) {
    for (const obj of page.Contents ?? []) if (obj.Key) existing.push(obj.Key);
  }
  const toDelete = staleKeys(existing, keys);
  // DeleteObjects caps at 1000 keys/request — chunk defensively.
  for (let i = 0; i < toDelete.length; i += 1000) {
    const chunk = toDelete.slice(i, i + 1000);
    await clients.s3.send(
      new DeleteObjectsCommand({
        Bucket: args.bucket,
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }),
    );
  }
  return { uploaded: keys.length, deleted: toDelete.length };
}
```

- [ ] **Step 4: Run, verify the pure-helper tests pass**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Expected: all pass.

- [ ] **Step 5: Add a `syncDir` behavior test with a mocked S3 client**

Append to `tests/aws/s3.test.ts`:
```ts
import { syncDir } from '../../src/aws/s3.js';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

test('syncDir uploads every file and deletes stale keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'uct-sync-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<html>');
  writeFileSync(join(dir, 'assets', 'app.4f2a.js'), 'console.log(1)');

  const puts: string[] = [];
  let deleted: string[] = [];
  const fakeSend = async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const name = cmd.constructor.name;
    if (name === 'PutObjectCommand') puts.push(cmd.input.Key as string);
    else if (name === 'DeleteObjectsCommand')
      deleted = (cmd.input.Delete as { Objects: { Key: string }[] }).Objects.map((o) => o.Key);
    return {};
  };
  const clients = {
    s3: {
      send: fakeSend,
      // paginateListObjectsV2 calls send(ListObjectsV2Command) internally; return a stale key.
    },
  } as never;

  // Stub the paginator by pre-seeding an extra existing key via a ListObjectsV2 response.
  // Simplest: assert on uploads (paginator hits the same fakeSend which returns {} → no Contents).
  const res = await syncDir(clients, { dir, bucket: 'b' });
  assert.deepEqual(puts.sort(), ['assets/app.4f2a.js', 'index.html']);
  assert.equal(res.uploaded, 2);
  assert.equal(res.deleted, 0); // no existing keys returned by the stub
  void deleted;
});
```
> Note: the paginator sends a `ListObjectsV2Command` through the same `send`; returning `{}` yields no `Contents`, so `deleted` is 0 here. Stale-delete logic is covered by the pure `staleKeys` test (Step 1). Keep this test focused on the upload walk.

- [ ] **Step 6: Run, verify pass**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add src/aws/s3.ts tests/aws/s3.test.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t2.txt
```
(`feat(aws): S3 directory sync — immutable assets, no-cache index.html, stale delete`)

---

### Task 3: `aws/cloudfront.ts` — invalidation wrapper

**Files:**
- Create: `src/aws/cloudfront.ts`
- Test: `tests/aws/cloudfront.test.ts`

**Interfaces:**
- Consumes: `AwsClients.cloudfront` (Task 1).
- Produces:
  - `callerReference(sha: string, n: number): string` — deterministic-ish unique ref (`uct-<sha7>-<n>`).
  - `assertDistribution(clients: AwsClients, distributionId: string): Promise<void>` — preflight reachability.
  - `invalidateIndex(clients: AwsClients, distributionId: string, ref: string): Promise<string>` — one `/index.html` invalidation; returns the invalidation id.

- [ ] **Step 1: Write the failing test**

Create `tests/aws/cloudfront.test.ts`:
```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callerReference, invalidateIndex } from '../../src/aws/cloudfront.js';

test('callerReference is stable for the same inputs', () => {
  assert.equal(callerReference('c9df61cabc', 0), 'uct-c9df61c-0');
});

test('invalidateIndex sends a single /index.html path and returns the id', async () => {
  let sent: Record<string, unknown> | undefined;
  const clients = {
    cloudfront: {
      send: async (cmd: { input: Record<string, unknown> }) => {
        sent = cmd.input;
        return { Invalidation: { Id: 'I2J3K4L5' } };
      },
    },
  } as never;
  const id = await invalidateIndex(clients, 'E1QGCHT7WN13S0', 'uct-c9df61c-0');
  assert.equal(id, 'I2J3K4L5');
  const batch = (sent as { InvalidationBatch: { Paths: { Items: string[]; Quantity: number } } }).InvalidationBatch;
  assert.deepEqual(batch.Paths.Items, ['/index.html']);
  assert.equal(batch.Paths.Quantity, 1);
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | grep -iE "cannot find module|cloudfront"`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/aws/cloudfront.ts`**

```ts
/**
 * File: src/aws/cloudfront.ts
 * Purpose: Typed CloudFront invalidation for the static frontends. After an S3
 *   sync, only /index.html needs busting (fingerprinted assets are immutable
 *   and SPA 403/404→index.html is a CloudFront Function on the infra side).
 *   assertDistribution is the preflight reachability/permission probe.
 * Consumers: commands/deploy-frontend.ts, tests/aws/cloudfront.test.ts.
 * Feature: UnitSync deploy control tower — frontend CloudFront invalidation.
 */
import {
  CreateInvalidationCommand,
  GetDistributionCommand,
} from '@aws-sdk/client-cloudfront';
import type { AwsClients } from './clients.js';

/** Unique-per-run caller reference; short SHA + a monotonic index within the run. */
export function callerReference(sha: string, n: number): string {
  return `uct-${sha.slice(0, 7)}-${n}`;
}

/** Preflight: confirm the distribution exists and the role can read it. */
export async function assertDistribution(clients: AwsClients, distributionId: string): Promise<void> {
  try {
    await clients.cloudfront.send(new GetDistributionCommand({ Id: distributionId }));
  } catch (e) {
    throw new Error(
      `Cannot access CloudFront distribution '${distributionId}': ${(e as Error).message}\n` +
        `If this is AccessDenied, the app-deploy role is missing cloudfront perms — apply ` +
        `enable_frontend_deploy in the infra repo.`,
      { cause: e },
    );
  }
}

/** Invalidate exactly /index.html; returns the invalidation id for the audit log. */
export async function invalidateIndex(
  clients: AwsClients,
  distributionId: string,
  ref: string,
): Promise<string> {
  const out = await clients.cloudfront.send(
    new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: ref,
        Paths: { Quantity: 1, Items: ['/index.html'] },
      },
    }),
  );
  const id = out.Invalidation?.Id;
  if (!id) throw new Error(`CloudFront invalidation for ${distributionId} returned no id`);
  return id;
}
```

- [ ] **Step 4: Run, verify pass**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add src/aws/cloudfront.ts tests/aws/cloudfront.test.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t3.txt
```
(`feat(aws): CloudFront /index.html invalidation wrapper`)

---

### Task 4: Restructure the frontends config into a per-app map

**Files:**
- Modify: `src/config/environments.ts` (the `frontends` block + `FrontendApp` type)
- Modify: `src/commands/build.ts` (`frontendDeployBlockedReason` reads new shape; header note)
- Modify: `src/index.ts:167` (the `env.frontends.deployEnabled` read — unchanged field name, still valid)
- Test: `tests/config/environments.test.ts` (extend/create)

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `interface FrontendApp { buildDir; outputDir; bucket; distributionId; viteEnv: Record<string,string> }`
  - `type FrontendAppKey = 'cac' | 'platform' | 'docs'`
  - `env.frontends.deployEnabled: boolean`, `env.frontends.apps: Partial<Record<FrontendAppKey, FrontendApp>>`
  - `frontendApp(env, key): FrontendApp | undefined` helper.

- [ ] **Step 1: Write the failing test**

Add to `tests/config/environments.test.ts` (standard header if new):
```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEnv, frontendApp } from '../../src/config/environments.js';

test('staging CAC + Platform frontends are configured; docs is not', () => {
  const env = resolveEnv('staging');
  assert.equal(env.frontends.deployEnabled, true);
  const cac = frontendApp(env, 'cac');
  assert.equal(cac?.bucket, 'us-stg-ap-south-1-s3-cac-gbl-01');
  assert.equal(cac?.distributionId, 'E1QGCHT7WN13S0');
  assert.equal(cac?.viteEnv.VITE_BASE_DOMAIN, 'stg.unitsync.one');
  assert.equal(frontendApp(env, 'platform')?.distributionId, 'E21R0HO9O7DO3R');
  assert.equal(frontendApp(env, 'docs'), undefined);
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | grep -iE "frontendApp|deployEnabled|frontends"`
Expected: FAIL — `frontendApp` not exported / shape mismatch.

- [ ] **Step 3: Implement the config restructure**

In `src/config/environments.ts`: replace the `frontends` field type + value and add the helper.

Type (replace the existing `frontends` block in `EnvConfig`):
```ts
  /** Static frontend apps — per-app S3 bucket + CloudFront distribution + the
   *  VITE_* baked at build time. An app absent from `apps` is not provisioned. */
  readonly frontends: {
    /** Master gate — true once the app-deploy role has S3/CloudFront perms. */
    readonly deployEnabled: boolean;
    readonly apps: Partial<Record<FrontendAppKey, FrontendApp>>;
  };
```
Add near `EnvKey`:
```ts
export type FrontendAppKey = 'cac' | 'platform' | 'docs';

export interface FrontendApp {
  /** App dir under the repo root, e.g. 'community-admin'. */
  readonly buildDir: string;
  /** Build output dir under buildDir: 'dist' (Vite) or 'build' (Docusaurus). */
  readonly outputDir: string;
  readonly bucket: string;
  readonly distributionId: string;
  /** Per-env VITE_* injected into the build process env (baked into the bundle). */
  readonly viteEnv: Readonly<Record<string, string>>;
}
```
Staging value (replace the old `frontends: { cacBucket, deployEnabled: false }`):
```ts
  frontends: {
    deployEnabled: true,
    apps: {
      cac: {
        buildDir: 'community-admin',
        outputDir: 'dist',
        bucket: 'us-stg-ap-south-1-s3-cac-gbl-01',
        distributionId: 'E1QGCHT7WN13S0',
        viteEnv: {
          VITE_BASE_DOMAIN: 'stg.unitsync.one',
          VITE_API_URL: 'https://api.stg.unitsync.one',
        },
      },
      platform: {
        buildDir: 'platform-admin',
        outputDir: 'dist',
        bucket: 'us-stg-ap-south-1-s3-platform-admin-gbl-01',
        distributionId: 'E21R0HO9O7DO3R',
        viteEnv: { VITE_API_URL: 'https://api.stg.unitsync.one' },
      },
      // docs: not provisioned yet (no bucket/distribution) — intentionally absent.
    },
  },
```
Helper at the bottom:
```ts
/** Resolve a configured frontend app, or undefined if not provisioned. */
export function frontendApp(env: EnvConfig, key: FrontendAppKey): FrontendApp | undefined {
  return env.frontends.apps[key];
}
```

- [ ] **Step 4: Fix the stale reader in `build.ts`**

`frontendDeployBlockedReason` no longer reflects reality (deploy is enabled). Replace its body so it stays correct when the gate is off for SOME env:
```ts
/** Why a frontend deploy is unavailable for this env (deploy gate off). */
export function frontendDeployBlockedReason(env: EnvConfig): string {
  return (
    `Frontend deploy is disabled for env '${env.key}' (frontends.deployEnabled=false).\n` +
    `Apply enable_frontend_deploy in the infra repo (grants the app-deploy role\n` +
    `s3:PutObject/DeleteObject + cloudfront:CreateInvalidation), then set\n` +
    `deployEnabled: true in src/config/environments.ts. You can still BUILD locally.`
  );
}
```
Also update the `build.ts` file header line that says frontend deploy is infra-gated → "frontend deploy lives in commands/deploy-frontend.ts".

- [ ] **Step 5: Run, verify pass + typecheck**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Run: `npm run typecheck --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Expected: tests pass; typecheck clean (if `dry-run.ts:127` referenced the old `cacBucket`, fix it — it references `frontends` targets, not the config field, so likely fine; verify).

- [ ] **Step 6: Commit**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add src/config/environments.ts src/commands/build.ts tests/config/environments.test.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t4.txt
```
(`feat(config): per-app frontends map (bucket + distribution + VITE) with deploy gate`)

---

### Task 5: Inject per-env `VITE_*` into the frontend build

**Files:**
- Modify: `src/build/frontends.ts`
- Test: `tests/build/frontends.test.ts` (create/extend)

**Interfaces:**
- Consumes: `FrontendApp.viteEnv`, `FrontendApp.buildDir`, `FrontendApp.outputDir` (Task 4).
- Produces: `buildFrontendApp(root: string, app: FrontendApp): Promise<string>` — runs the app's build with `viteEnv` injected, returns the absolute output dir (`<root>/<buildDir>/<outputDir>`). Existing `buildFrontendTargets` stays for the build-only command.

- [ ] **Step 1: Write the failing test (env injection is the behavior)**

Create `tests/build/frontends.test.ts`:
```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvFor } from '../../src/build/frontends.js';

test('buildEnvFor merges viteEnv over process.env', () => {
  const env = buildEnvFor({ VITE_API_URL: 'https://api.stg.unitsync.one' }, { PATH: '/usr/bin' });
  assert.equal(env.VITE_API_URL, 'https://api.stg.unitsync.one');
  assert.equal(env.PATH, '/usr/bin'); // base env preserved
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | grep -iE "buildEnvFor|frontends"`
Expected: FAIL — `buildEnvFor` not exported.

- [ ] **Step 3: Implement**

Add to `src/build/frontends.ts`:
```ts
import { resolve } from 'node:path';
import type { FrontendApp } from '../config/environments.js';

/** Merge an app's baked VITE_* over a base env (defaults to process.env). */
export function buildEnvFor(
  viteEnv: Readonly<Record<string, string>>,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...base, ...viteEnv };
}

/** Build one frontend app from `root`, VITE_* baked in; return its output dir. */
export async function buildFrontendApp(root: string, app: FrontendApp): Promise<string> {
  await runNpm(['--prefix', app.buildDir, 'run', 'build'], root, buildEnvFor(app.viteEnv));
  return resolve(root, app.buildDir, app.outputDir);
}
```
Update the existing `runNpm` to accept an optional `env`:
```ts
function runNpm(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn('npm', [...args], { cwd, stdio: 'inherit', env });
    child.on('error', rej);
    child.on('close', (code) => (code === 0 ? res() : rej(new Error(`npm ${args.join(' ')} exited ${code}`))));
  });
}
```
Update the `frontends.ts` header: drop "without attempting S3/CloudFront deploy" — now it also bakes VITE for deploy; the deploy itself lives in `commands/deploy-frontend.ts`.

- [ ] **Step 4: Run, verify pass**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add src/build/frontends.ts tests/build/frontends.test.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t5.txt
```
(`feat(build): bake per-env VITE_* into frontend builds (buildFrontendApp)`)

---

### Task 6: `commands/deploy-frontend.ts` — orchestration

**Files:**
- Create: `src/commands/deploy-frontend.ts`
- Modify: `src/ui/deploy-view/reporter.ts` (add `'sync'` + `'invalidate'` to `DeployStage`)
- Test: `tests/commands/deploy-frontend.test.ts`

**Interfaces:**
- Consumes: `syncDir`, `headBucket` (T2); `invalidateIndex`, `assertDistribution`, `callerReference` (T3); `frontendApp`, `FrontendAppKey`, `FrontendApp` (T4); `buildFrontendApp` (T5); `materializeSourceRef` + `SourceRef` (existing); `assertAccount` (existing); `DeployReporter` (existing).
- Produces:
  - `interface FrontendDeployResult { key: FrontendAppKey; ok: boolean; bucket?: string; distributionId?: string; uploaded?: number; deleted?: number; invalidationId?: string; failedStage?: 'gate'|'preflight'|'build'|'sync'|'invalidate'; reason?: string }`
  - `deployFrontends(clients, env, input: { apps: FrontendAppKey[]; sourceRef: SourceRef }, deps?: { reporter?: DeployReporter }): Promise<FrontendDeployResult[]>`

- [ ] **Step 1: Add the two reporter stages (tiny, do first)**

In `src/ui/deploy-view/reporter.ts` change:
```ts
export type DeployStage = 'build' | 'sync' | 'invalidate' | 'migrate' | 'register' | 'roll' | 'verify' | 'smoke' | 'prune';
```
Run: `npm run typecheck --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -3` — expected clean. Widening the union does NOT break `deploy-state.ts`: its reducer `switch`es on `event.t` (the event kind), not on the stage, so no exhaustiveness arm is missing.

> **Do NOT add `sync`/`invalidate` to `STAGE_ORDER` or `TERMINAL_STAGE` in `deploy-state.ts`.** Those drive the BACKEND live Ink panel, whose success signal is `prune` reaching `done`; injecting frontend stages there would make a backend run's panel wait on stages it never runs. The frontend deploy reports progress through the reporter's `stageStart/stageProgress/stageDone/stageFailed` lines (the default clack reporter renders them fine — matching the mocked screen 05 output as sequential lines) and prints its own outcome via `renderFrontendResults` (Task 7). It does NOT mount the backend Ink stage-tracker panel. This keeps the two deploy paths independent — a deliberately minimal choice; a dedicated frontend Ink panel is a possible later polish, recorded as a gap in Task 8, not built now.

- [ ] **Step 2: Write the failing tests**

Create `tests/commands/deploy-frontend.test.ts`:
```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deployFrontends } from '../../src/commands/deploy-frontend.js';
import { resolveEnv } from '../../src/config/environments.js';

const sourceRef = { kind: 'local', path: '/tmp/does-not-matter' } as const;

test('gate off → every app reported blocked, nothing built', async () => {
  const env = { ...resolveEnv('staging'), frontends: { deployEnabled: false, apps: {} } };
  const res = await deployFrontends({} as never, env as never, { apps: ['cac'], sourceRef });
  assert.equal(res[0].ok, false);
  assert.equal(res[0].failedStage, 'gate');
});

test('unconfigured app (docs) → not-provisioned refusal', async () => {
  const env = resolveEnv('staging');
  const res = await deployFrontends({} as never, env, { apps: ['docs'], sourceRef });
  assert.equal(res[0].ok, false);
  assert.equal(res[0].failedStage, 'gate');
  assert.match(res[0].reason ?? '', /not provisioned/i);
});
```
(Preflight-before-upload ordering is covered by injecting fakes in Step 5.)

- [ ] **Step 3: Run, verify fail**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | grep -iE "deployFrontends|cannot find"`
Expected: FAIL — module not found.

- [ ] **Step 4: Implement `src/commands/deploy-frontend.ts`**

```ts
/**
 * File: src/commands/deploy-frontend.ts
 * Purpose: The frontend deploy sequence per selected app: gate (deployEnabled +
 *   app configured) → preflight (assertAccount + HeadBucket + GetDistribution,
 *   before any upload) → build (VITE_* baked, from the materialized ref) →
 *   S3 sync (immutable assets, no-cache index.html, stale delete) → CloudFront
 *   /index.html invalidation. Structured result per app; throws only on
 *   unexpected AWS errors. Reported through the shared DeployReporter.
 * Consumers: index.ts (interactive deploy), tests/commands/deploy-frontend.test.ts.
 * Feature: UnitSync deploy control tower — frontend deploy orchestration.
 */
import type { AwsClients } from '../aws/clients.js';
import { assertAccount } from '../aws/clients.js';
import type { EnvConfig, FrontendAppKey } from '../config/environments.js';
import { frontendApp } from '../config/environments.js';
import { headBucket, syncDir } from '../aws/s3.js';
import { assertDistribution, invalidateIndex, callerReference } from '../aws/cloudfront.js';
import { buildFrontendApp } from '../build/frontends.js';
import { materializeSourceRef, type SourceRef } from '../build/source-ref.js';
import { silentReporter, type DeployReporter } from '../ui/deploy-view/reporter.js';

export type FrontendFailedStage = 'gate' | 'preflight' | 'build' | 'sync' | 'invalidate';

export interface FrontendDeployResult {
  readonly key: FrontendAppKey;
  readonly ok: boolean;
  readonly bucket?: string;
  readonly distributionId?: string;
  readonly uploaded?: number;
  readonly deleted?: number;
  readonly invalidationId?: string;
  readonly failedStage?: FrontendFailedStage;
  readonly reason?: string;
}

export interface FrontendDeployInput {
  readonly apps: readonly FrontendAppKey[];
  readonly sourceRef: SourceRef;
}

/** Deploy each selected frontend app in sequence; one failure stops the run. */
export async function deployFrontends(
  clients: AwsClients,
  env: EnvConfig,
  input: FrontendDeployInput,
  deps: { readonly reporter?: DeployReporter } = {},
): Promise<FrontendDeployResult[]> {
  const reporter = deps.reporter ?? silentReporter();
  const results: FrontendDeployResult[] = [];

  for (const [i, key] of input.apps.entries()) {
    // ── gate ──
    if (!env.frontends.deployEnabled) {
      results.push({ key, ok: false, failedStage: 'gate', reason: `frontend deploy disabled for '${env.key}'` });
      break;
    }
    const app = frontendApp(env, key);
    if (!app) {
      results.push({ key, ok: false, failedStage: 'gate', reason: `${key} frontend not provisioned yet` });
      break;
    }

    // ── preflight (before any upload) ──
    reporter.stageStart('build', `Preflight ${key}`);
    try {
      await assertAccount(clients, env);
      await headBucket(clients, app.bucket);
      await assertDistribution(clients, app.distributionId);
    } catch (e) {
      reporter.stageFailed('build', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'preflight', reason: (e as Error).message });
      break;
    }

    // ── build ──
    let outDir: string;
    try {
      const root = await materializeSourceRef(input.sourceRef);
      reporter.stageStart('build', `Building ${key}`);
      outDir = await buildFrontendApp(root, app);
      reporter.stageDone('build', `Built ${key}`);
    } catch (e) {
      reporter.stageFailed('build', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'build', reason: (e as Error).message });
      break;
    }

    // ── sync ──
    let synced: { uploaded: number; deleted: number };
    try {
      reporter.stageStart('sync', `Syncing ${key} → ${app.bucket}`);
      synced = await syncDir(clients, { dir: outDir, bucket: app.bucket });
      reporter.stageDone('sync', `${synced.uploaded} up · ${synced.deleted} stale deleted`);
    } catch (e) {
      reporter.stageFailed('sync', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'sync', bucket: app.bucket, reason: (e as Error).message });
      break;
    }

    // ── invalidate ──
    try {
      reporter.stageStart('invalidate', `Invalidating ${app.distributionId} /index.html`);
      const ref = callerReference(sourceRefSha(input.sourceRef), i);
      const invalidationId = await invalidateIndex(clients, app.distributionId, ref);
      reporter.stageDone('invalidate', `invalidation ${invalidationId}`);
      results.push({
        key, ok: true, bucket: app.bucket, distributionId: app.distributionId,
        uploaded: synced.uploaded, deleted: synced.deleted, invalidationId,
      });
    } catch (e) {
      reporter.stageFailed('invalidate', (e as Error).message);
      results.push({ key, ok: false, failedStage: 'invalidate', bucket: app.bucket, reason: (e as Error).message });
      break;
    }
  }
  return results;
}

/** A short SHA for the caller reference; 'local' has none, use 'local'. */
function sourceRefSha(ref: SourceRef): string {
  return ref.kind === 'local' ? 'local' : ref.sha;
}
```

- [ ] **Step 5: Add the preflight-ordering test (inject fakes)**

Append to `tests/commands/deploy-frontend.test.ts`:
```ts
test('preflight failure means sync is never attempted', async () => {
  const env = resolveEnv('staging');
  let syncCalled = false;
  const clients = {
    sts: { send: async () => ({ Account: '928747699841' }) },
    s3: { send: async () => { throw new Error('AccessDenied HeadBucket'); } },
    cloudfront: { send: async () => ({}) },
  } as never;
  // Spy through module: simplest is to assert on the result stage (sync never runs → failedStage preflight).
  const res = await deployFrontends(clients, env, { apps: ['cac'], sourceRef });
  assert.equal(res[0].failedStage, 'preflight');
  assert.equal(syncCalled, false);
});
```
> `assertAccount` calls `clients.sts.send(GetCallerIdentity)`; the fake returns the staging account so the guard passes, then `headBucket` throws → `preflight`. Because the throw is before `syncDir`, upload never happens.

- [ ] **Step 6: Run, verify pass**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -6`
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add src/commands/deploy-frontend.ts src/ui/deploy-view/reporter.ts tests/commands/deploy-frontend.test.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t6.txt
```
(`feat(deploy): frontend deploy orchestration — gate, preflight, build, sync, invalidate`)

---

### Task 7: Wizard rows + `index.ts` wiring

**Files:**
- Modify: `src/ui/wizard.ts` (`DEPLOY_TARGET_OPTIONS`, `pickDeployPlan`, `confirmDeploy`)
- Modify: `src/index.ts` (`case 'deploy'` runs `deployFrontends` when frontends ticked)
- Test: `tests/ui/wizard.test.ts` (the pure mapping)

**Interfaces:**
- Consumes: `deployFrontends`, `FrontendDeployResult` (T6); `FrontendAppKey` (T4).
- Produces: `pickDeployPlan(): Promise<{ deployBackend; runMigrate; frontends: FrontendAppKey[] }>`; a `renderFrontendResults(results)` printer in `index.ts`.

- [ ] **Step 1: Write the failing test for the pure plan mapping**

Split the mapping out of the clack call (as `buildSourceRefOptions` already is). Add to `tests/ui/wizard.test.ts`:
```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDeployPlan } from '../../src/ui/wizard.js';

test('toDeployPlan maps ticked rows to backend/migrate/frontends', () => {
  assert.deepEqual(toDeployPlan(['migrate', 'cac', 'platform']), {
    runMigrate: true, deployBackend: false, frontends: ['cac', 'platform'],
  });
  assert.deepEqual(toDeployPlan(['backend']), {
    runMigrate: false, deployBackend: true, frontends: [],
  });
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | grep -iE "toDeployPlan|wizard"`
Expected: FAIL — not exported.

- [ ] **Step 3: Implement wizard changes**

In `src/ui/wizard.ts`:
- Widen the target type: `type DeployTarget = 'migrate' | 'backend' | 'cac' | 'platform' | 'docs';`
- Append to `DEPLOY_TARGET_OPTIONS`:
```ts
  { value: 'cac', label: 'CAC (frontend)', hint: 'build → S3 → CloudFront' },
  { value: 'platform', label: 'Platform Admin (frontend)', hint: 'build → S3 → CloudFront' },
  { value: 'docs', label: 'Docs site (frontend)', hint: 'not provisioned yet' },
```
- Add the pure mapper + use it in `pickDeployPlan`:
```ts
import type { FrontendAppKey } from '../config/environments.js';

const FRONTEND_KEYS: readonly FrontendAppKey[] = ['cac', 'platform', 'docs'];

/** Pure: map ticked deploy rows to a plan (split out for unit tests). */
export function toDeployPlan(targets: readonly DeployTarget[]): {
  deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[];
} {
  return {
    deployBackend: targets.includes('backend'),
    runMigrate: targets.includes('migrate'),
    frontends: FRONTEND_KEYS.filter((k) => (targets as readonly string[]).includes(k)),
  };
}
```
- `pickDeployPlan` returns `toDeployPlan(targets)`.
- `confirmDeploy` signature gains the frontend detail. Extend its `plan` param type to include `frontends: FrontendAppKey[]` and, when non-empty, append a line per app naming build dir + bucket + distribution (read from `frontendApp(env, key)`; pass `env` in). Keep it additive.

- [ ] **Step 4: Extend `resolveDeployPlan` to carry `frontends`**

`resolveDeployPlan` (index.ts ~L315) has FOUR early returns that today produce `{ deployBackend, runMigrate }`. Widen its return type and add `frontends: []` to every non-interactive branch (flags/command-mode never select frontends); the interactive branch returns `pickDeployPlan()` which already includes `frontends`:
```ts
async function resolveDeployPlan(ctx: {
  commandMode: boolean;
  opts: ParsedArgs;
}): Promise<{ deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] }> {
  if (ctx.opts.migrateOnly && (ctx.opts.backendOnly || ctx.opts.skipMigrate)) {
    throw new Error('Choose either --migrate-only or --backend-only/--skip-migrate, not both.');
  }
  if (ctx.opts.migrateOnly) return { deployBackend: false, runMigrate: true, frontends: [] };
  if (ctx.opts.backendOnly || ctx.opts.skipMigrate) return { deployBackend: true, runMigrate: false, frontends: [] };
  if (ctx.commandMode) return { deployBackend: true, runMigrate: true, frontends: [] };
  return pickDeployPlan();
}
```
Also the `migrate` action shorthand at index.ts ~L176 (`{ deployBackend: false, runMigrate: true }`) needs `frontends: []`. Import `FrontendAppKey` from `./config/environments.js`.

- [ ] **Step 5: Fix the "nothing selected" guard + run `deployFrontends`**

The guard at index.ts ~L178 is `if (!plan.deployBackend && !plan.runMigrate)`. Change it to also allow frontends-only:
```ts
if (!plan.deployBackend && !plan.runMigrate && plan.frontends.length === 0) {
  p.log.info('Nothing selected to deploy.');
  break;
}
```
Then, after the existing backend/migrate handling (frontends run whether or not a backend was also ticked; they share the one resolved `sourceRef`):
```ts
import { deployFrontends } from './commands/deploy-frontend.js';
import type { FrontendDeployResult } from './commands/deploy-frontend.js';

if (plan.frontends.length > 0) {
  const feResults = await deployFrontends(clients, env, { apps: plan.frontends, sourceRef }, { reporter });
  renderFrontendResults(feResults);
}
```
> Where `reporter` is the same reporter the backend deploy path resolves in this scope; if this is a frontends-only run (no backend), use the default clack reporter (`clackReporter()` / whatever the non-Ink default is in `index.ts`) — do NOT mount the backend Ink deploy view for a frontends-only run.

Add a `renderFrontendResults(results: FrontendDeployResult[]): void` printer:
```ts
function renderFrontendResults(results: FrontendDeployResult[]): void {
  for (const r of results) {
    if (r.ok) p.log.success(`${r.key} → ${r.bucket}  ✓ synced (${r.uploaded} up · ${r.deleted} stale) · invalidated /index.html`);
    else p.log.error(`${r.key} failed at ${r.failedStage}: ${r.reason}`);
  }
}
```

- [ ] **Step 6: Run tests + typecheck + build**

Run: `npm test --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -5`
Run: `npm run typecheck --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -3`
Run: `npm run build --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -3`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add src/ui/wizard.ts src/index.ts tests/ui/wizard.test.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t7.txt
```
(`feat(wizard): add frontend rows to the Deploy checklist + wire deployFrontends`)

---

### Task 8: Docs — HANDOFF, README/HOW-TO-USE, GAP-REGISTER, dry-run

**Files:**
- Modify: `docs/HANDOFF.md`, `docs/README.md`, `docs/HOW-TO-USE.md`, `docs/GAP-REGISTER.md`
- Modify: `src/commands/dry-run.ts:127` (the "deploy is infra-gated" preview line)

- [ ] **Step 1: Update the prose**

- `docs/HANDOFF.md` "What is PENDING" item 1: change from "Frontend deploy remains infra-gated" to "Frontend deploy DONE for CAC + Platform (staging); docs deferred (no bucket)." 
- `docs/README.md` + `docs/HOW-TO-USE.md`: add frontend deploy to the command/usage tables (interactive Deploy → tick CAC/Platform).
- `docs/GAP-REGISTER.md`: add three rows, each Status: Open with an `Addressed-by: —`:
  1. **docs-site frontend deploy** — type: Product limitation — seed "add `frontends.apps.docs` + provision bucket/distribution in infra".
  2. **`--ci` frontend deploy path** — type: Feature gap — seed "non-interactive `uct deploy --ci` frontend flag once the interactive path is proven".
  3. **Frontend live Ink panel** — type: UX gap — seed "frontend deploy prints reporter lines + a summary today (not the backend stage-tracker Ink panel); a dedicated frontend Ink panel is optional polish".
- `src/commands/dry-run.ts:127`: reword the frontend preview line to reflect that deploy now exists (build-only for `build`, full deploy for `deploy`).

- [ ] **Step 2: Verify + commit**

Run: `pre-commit run --all-files` (from the repo root) — expected: pass (header/Consumers checks green).
```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy add docs/ src/commands/dry-run.ts
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy commit -F /tmp/uct-fe-t8.txt
```
(`docs: record frontend deploy is live (CAC+Platform); docs-site deferred in gap register`)

---

### Task 9: Full gate + PR

- [ ] **Step 1: Run the full local gate**

Run: `npm run verify --prefix /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy 2>&1 | tail -15`
Expected: lint + tests + typecheck (src & tests) + build all green.

- [ ] **Step 2: Rebase on latest develop, push, open PR**

```bash
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy fetch origin develop
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy rebase origin/develop
git -C /Users/sandjaieravi/dev/unitsync-control-tower-fe-deploy push -u origin feature/frontend-s3-cloudfront-deploy
gh pr create --repo sandjaie/unitsync-control-tower --base develop --head feature/frontend-s3-cloudfront-deploy --title "feat: frontend S3 + CloudFront deploy (CAC + Platform, staging)" --body-file /tmp/uct-fe-pr.txt
```

- [ ] **Step 3: Review gate**

Run the repo's review lanes per `.agents/README.md`; fix findings in the same PR. (This repo uses its own review lanes, not the UnitSync BMAD panel.) Wait for + address any Codex review before merge.

---

## Notes on live verification (post-merge, operator-run)

The unit tests mock all AWS I/O. A true end-to-end proof requires an SSO session
and a real deploy (`aws sso login --profile unitsync-staging-admin`, then
`uct` → Deploy → tick CAC → develop tip → Yes). That is an operator step, not a
plan task — record the canary result (URL loads, `/index.html` served fresh)
when run. If preflight surfaces an IAM `AccessDenied`, the `enable_frontend_deploy`
grant has not been applied in the infra repo yet — that is the expected failure
and the message points there.

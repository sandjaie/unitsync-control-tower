# Artifact Split — Full Implementation Plan (PR set 2, Steps 0–5)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `uct build` write an immutable per-env frontend artifact (`frontend/<app>/<slug>-<sha7>-<env>.tar.gz`) to the shared-account S3 bucket, and make `uct deploy` pull + unpack that artifact instead of rebuilding — including artifact-based rollback, the strict build↔deploy UI handoff, and removing the rebuild-at-deploy path entirely. The full artifact split (Steps 0–5); Steps 6 (backend ECR picker) and 7 (prod/promote, Phase E) remain out of scope.

**Architecture:** The frontend build producer routes through `buildFrontendApp` (which bakes the chosen env's `VITE_*` via `buildEnvFor`) instead of the parallel `buildFrontendTargets`/`TARGETS` table (which bakes no per-env config) — so the artifact carries correct env config, and the now-dead `buildFrontendTargets`/`TARGETS` are deleted (one env-aware frontend builder for both build and deploy). The Build UI flow gains an env picker (Source → Env → Apps). After each frontend build, the producer tars the output dir and `PutObject`s it to the shared bucket with provenance metadata. The consumer `GetObject`s + untars the chosen tar to produce `outDir`, then reuses the existing `syncDir`/`invalidate`/audit stages verbatim. Cross-account access needs ZERO code — the existing staging-profile S3 client reaches the shared bucket by name, gated by an already-applied bucket resource policy.

**Tech Stack:** TypeScript (ESM, `.js` specifiers), `@aws-sdk/client-s3` (`PutObjectCommand`, `GetObjectCommand`, `ListObjectsV2Command`, `HeadObjectCommand`), `node:child_process` `spawn` (tar), `node:fs/promises` `mkdtemp`/`rm`, `node:os` `tmpdir`, `node:test` + `node:assert/strict`, Ink/React for the shell env-picker wiring.

## Global Constraints

- **No new dependencies.** `tar`/`gzip` are POSIX-native (`spawn('tar', …)`); AWS SDK S3 client is already a dep. No new package.
- **ESM import specifiers end in `.js`** even for `.ts` sources.
- **Tests are `node:test`** (`import { describe, it } from 'node:test'; import assert from 'node:assert/strict';`), files `tests/*.test.ts`, run by `node --import tsx --test tests/*.test.ts`. AWS is faked by stubbing `clients.s3.send` and routing on `cmd.constructor.name` — never a mocking library. Clients object is `{ s3: { send: fakeSend } } as never`.
- **Verify gate** after every task: `npm run verify` (lint + test + typecheck + test:typecheck + build + verify:install). A task is not done until green.
- **CI + local run on Node 24** (`.nvmrc`=24, `engines.node`>=24).
- **`header-consumers-truth` pre-commit gate is BIDIRECTIONAL and STRICT:** a new file's `Consumers:` header must name only real current importers (src-relative path, NO `src/` prefix, NO filename that doesn't import it yet — use plain prose with no filename when there are none). When a new file imports an existing module, that module's OWN `Consumers:` header must add the new importer. `exactOptionalPropertyTypes` is ON (never pass an optional prop as literal `undefined`; use a conditional spread). Lint hard-errors on unused imports.
- **The artifacts bucket is `us-shared-ap-south-1-s3-artifacts-reg-01` in shared account `494506752611`.** `uct` runs under the staging profile; it reaches this bucket BY NAME via the existing single S3 client (`clients.s3`) — the bucket resource policy is already applied (uct has PutObject/GetObject/ListBucket on `frontend/*`). No cross-account client, no AssumeRole.
- **Key scheme:** `frontend/<app>/<tagPrefix(ref)>-<sha7>-<env>.tar.gz`, e.g. `frontend/platform/develop-abc123f-staging.tar.gz`. `<app>` ∈ `cac | platform` (**`docs` excluded** — not provisioned, outputs `build/` not `dist/`). Reuse `tagPrefix`+`sha7`, NOT `deployTag` (its `uniqueTagSuffix` breaks greppability).
- **`docs` app is excluded** from the artifact producer/consumer throughout. `FrontendAppKey` still includes it; the artifact code skips it.
- **Scope is Steps 0–5** (config + producer + consumer + rollback + UI handoff + delete rebuild path). Backend ECR picker (Step 6) and prod/promote (Step 7, Phase E) are OUT of scope. Ordering matters: Steps 0–2 add the deploy-from-artifact path as a NEW gated entry alongside the untouched rebuild path; Step 4 makes artifact the default; Step 5 deletes the rebuild path last, only after 1–4 are proven.
- **The backend deploy sequence stays byte-for-byte untouched** throughout. This work only changes the FRONTEND build/deploy path. Command mode (`uct deploy --ci`) frontend behavior changes only at Step 4/5 (when artifact becomes default) — flag any command-mode change for the deploy-safety lane.

---

## File Structure

**New:**
- `src/config/shared.ts` — `SHARED_ACCOUNT`, `ARTIFACTS_BUCKET` constants. Account-level, one per account (mirrors how `registryAccountId` is shared).
- `src/build/frontend-artifact.ts` — the producer: `artifactKey(app, ref, sha, env)` (pure), `packArtifact(outDir)` (tar → Buffer), `uploadArtifact(clients, key, buf, metadata)` (PutObject). Plus `artifactMetadata(...)` builder.
- `src/aws/artifacts.ts` — the consumer + listing: `listArtifacts(clients, app, env)` (ListObjectsV2 + HeadObject last N → picker rows), `downloadAndUnpack(clients, key)` (GetObject + tar -xzf → outDir). Plus `ArtifactRow` type + `artifactPickerRows`.
- Test files: `tests/shared-config.test.ts`, `tests/frontend-artifact.test.ts`, `tests/artifacts.test.ts`, plus additions to `tests/build.test.ts`/`tests/deploy-frontend.test.ts` as needed.

**Modified:**
- `src/build/docker.ts` — export `tagPrefix` (was private) so the artifact key stem reuses it.
- `src/build/frontends.ts` — DELETE `TARGETS`, `buildFrontendTargets`, `FrontendTarget`, `FrontendBuildTarget`, `FrontendBuildResult` (dead after the reroute). Keep `buildFrontendApp`, `buildEnvFor`, `installArgsFor`, `frontendLabel` (but `frontendLabel` reads `TARGETS` — must be re-sourced; see Task 6).
- `src/commands/build.ts` — reroute the frontend loop in `buildTargetsForSelection` to `buildFrontendApp(root, frontendApp(env, key), …)` using the chosen env; call the producer (tar+upload) after each build. `BuildResult.frontends` element type changes.
- `src/ui/shell/Shell.tsx` + `screen-stack.ts` — insert an env step into the Build flow (Source → Env → Apps); thread the chosen `EnvKey` through `FlowState` → `ResolvedAction.build` → `runBuild` → `buildTargetsForSelection`. Fix `onEnvPick` to capture the key.
- `src/commands/deploy-frontend.ts` — add `deployFrontendFromArtifact` (new fn alongside `deployFrontends`, does NOT replace it in Steps 0–2).
- `src/aws/s3.ts` — add `GetObjectCommand` import + a `getObjectBuffer` helper (or put it in `artifacts.ts`).
- `src/index.ts` / shell — add a gated "deploy from artifact" menu path (Step 2), default flow untouched.

---

## Task 1: Shared config constants

**Files:**
- Create: `src/config/shared.ts`
- Test: `tests/shared-config.test.ts`

**Interfaces:**
- Produces: `export const SHARED_ACCOUNT = '494506752611';` and `export const ARTIFACTS_BUCKET = 'us-shared-ap-south-1-s3-artifacts-reg-01';`

- [ ] **Step 1: Write the failing test**

```ts
// tests/shared-config.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SHARED_ACCOUNT, ARTIFACTS_BUCKET } from '../src/config/shared.js';

describe('shared config', () => {
  it('exposes the shared account and artifacts bucket', () => {
    assert.equal(SHARED_ACCOUNT, '494506752611');
    assert.equal(ARTIFACTS_BUCKET, 'us-shared-ap-south-1-s3-artifacts-reg-01');
  });
});
```

- [ ] **Step 2: Run test → FAIL** (module not found)

Run: `node --import tsx --test tests/shared-config.test.ts`

- [ ] **Step 3: Implement**

```ts
// src/config/shared.ts
/**
 * File: src/config/shared.ts
 * Purpose: Account-level constants shared across every env — the shared AWS
 *   account that owns the ECR repos and the frontend artifacts S3 bucket. One
 *   per account (not per env), mirroring how ecr.registryAccountId is shared.
 * Consumers: none yet — the artifact producer/consumer (added next).
 * Feature: UnitSync deploy control tower — artifact split.
 */

/** The shared AWS account that owns the ECR repos and the artifacts bucket. */
export const SHARED_ACCOUNT = '494506752611';

/** The shared-account S3 bucket holding frontend build artifacts (per-env tars
 *  under frontend/<app>/<slug>-<sha7>-<env>.tar.gz). Reached by name from the
 *  env's own S3 client; access is gated by the bucket resource policy. */
export const ARTIFACTS_BUCKET = 'us-shared-ap-south-1-s3-artifacts-reg-01';
```

- [ ] **Step 4: Run test → PASS**
- [ ] **Step 5: Full `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/config/shared.ts tests/shared-config.test.ts
git commit -m "feat(config): shared-account + artifacts-bucket constants for the artifact split"
```

---

## Task 2: Export tagPrefix for the artifact key stem

**Files:**
- Modify: `src/build/docker.ts` (add `export` to `tagPrefix`)
- Test: `tests/docker.test.ts` (add a `tagPrefix` case if one doesn't exist; else `tests/frontend-artifact.test.ts` covers it via `artifactKey` in Task 3 — but export must be testable)

**Interfaces:**
- Consumes: `TaggableRef` (already exported, `docker.ts:154`).
- Produces: `export function tagPrefix(ref: TaggableRef): string` (was private at `docker.ts:165`).

- [ ] **Step 1: Write the failing test**

```ts
// tests/docker.test.ts — ADD to the existing file (it already imports from docker.js)
import { tagPrefix } from '../src/build/docker.js';
// ... inside a new describe:
describe('tagPrefix (artifact key stem)', () => {
  it('produces a greppable slug per ref kind', () => {
    assert.equal(tagPrefix({ kind: 'develop' }), 'develop');
    assert.equal(tagPrefix({ kind: 'release', tag: 'v1.4.0' }), 'release-v1-4-0');
    assert.equal(tagPrefix({ kind: 'branch', name: 'feature/x' }), 'ref-feature-x');
    assert.equal(tagPrefix({ kind: 'custom', value: 'abc123' }), 'ref-abc123');
    assert.equal(tagPrefix({ kind: 'local' }), 'local');
  });
});
```

> If `tests/docker.test.ts` doesn't exist, create it with the standard `node:test` header. Check first with `ls tests/docker*.test.ts`.

- [ ] **Step 2: Run → FAIL** (`tagPrefix` not exported)

Run: `node --import tsx --test tests/docker.test.ts`

- [ ] **Step 3: Implement** — add `export` to `tagPrefix` in `src/build/docker.ts:165`:

```ts
// src/build/docker.ts — change line 165 from `function tagPrefix(` to:
export function tagPrefix(ref: TaggableRef): string {
```

(Body unchanged. `slugify` stays private — `tagPrefix` is the only thing the artifact code needs.)

- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green** (header-consumers gate: no new importer yet — Task 3 adds it and will update docker.ts's Consumers header then)
- [ ] **Step 6: Commit**

```bash
git add src/build/docker.ts tests/docker.test.ts
git commit -m "feat(build): export tagPrefix for the artifact key stem"
```

---

## Task 3: Artifact key + metadata (pure helpers)

**Files:**
- Create: `src/build/frontend-artifact.ts` (this task adds the PURE helpers; Tasks 4–5 add tar + upload)
- Modify: `src/build/docker.ts` Consumers header (add `build/frontend-artifact.ts`)
- Test: `tests/frontend-artifact.test.ts`

**Interfaces:**
- Consumes: `tagPrefix` from `./docker.js`; `TaggableRef` from `./docker.js`; `SourceRef` from `./source-ref.js`; `taggableRefOf` from `../commands/build.js` (or replicate — see note); `FrontendAppKey`, `EnvKey` from `../config/environments.js`; `BuildIdentityEnv` from `./deployment-env.js`.
- Produces:
  - `function artifactKey(app: FrontendAppKey, ref: SourceRef, sha: string, env: EnvKey): string` → `frontend/<app>/<tagPrefix(taggableRefOf(ref))>-<sha7>-<env>.tar.gz`
  - `interface ArtifactMetadata { 'uct-source-ref': string; 'uct-commit-sha': string; 'uct-version': string; 'uct-built-at': string; 'uct-built-by': string }`
  - `function artifactMetadata(idEnv: BuildIdentityEnv, builtAtIso: string, builtBy: string): ArtifactMetadata`

> Note on `taggableRefOf`: it lives in `src/commands/build.ts:55`. Importing `commands/build.ts` from `build/frontend-artifact.ts` may create a cycle (build.ts will import frontend-artifact.ts in Task 6). To avoid it, MOVE `taggableRefOf` into `src/build/source-ref.ts` (next to `SourceRef`) or a small shared module, re-export from build.ts for existing callers. Verify no cycle with `npm run build` after. If moving is heavy, replicate the tiny switch inline in frontend-artifact.ts and note it.

- [ ] **Step 1: Write the failing test**

```ts
// tests/frontend-artifact.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { artifactKey, artifactMetadata } from '../src/build/frontend-artifact.js';

describe('artifactKey', () => {
  it('builds the per-env key with the tagPrefix + sha7 stem', () => {
    assert.equal(
      artifactKey('platform', { kind: 'develop', sha: 'abc123f0000' }, 'abc123f0000', 'staging'),
      'frontend/platform/develop-abc123f-staging.tar.gz',
    );
    assert.equal(
      artifactKey('cac', { kind: 'release', tag: 'v1.4.0', sha: '9f2b1c0000' }, '9f2b1c0000', 'staging'),
      'frontend/cac/release-v1-4-0-9f2b1c0-staging.tar.gz',
    );
  });
});

describe('artifactMetadata', () => {
  it('maps the build identity env to uct-* object metadata', () => {
    const md = artifactMetadata(
      { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc123f0000', UNITSYNC_VERSION: '1.4.0' },
      '2026-07-09T00:00:00.000Z',
      'sandjaie',
    );
    assert.equal(md['uct-source-ref'], 'develop');
    assert.equal(md['uct-commit-sha'], 'abc123f0000');
    assert.equal(md['uct-version'], '1.4.0');
    assert.equal(md['uct-built-at'], '2026-07-09T00:00:00.000Z');
    assert.equal(md['uct-built-by'], 'sandjaie');
  });
});
```

- [ ] **Step 2: Run → FAIL** (module not found)
- [ ] **Step 3: Implement**

```ts
// src/build/frontend-artifact.ts
/**
 * File: src/build/frontend-artifact.ts
 * Purpose: The frontend artifact PRODUCER — build the per-env S3 key, the
 *   provenance metadata, tar the built output dir, and upload it to the shared
 *   artifacts bucket. Immutable, per (app, ref, env); reuses docker.ts's
 *   tagPrefix for a legible, greppable key stem shared with the sibling image.
 * Consumers: none yet — wired into commands/build.ts's frontend loop next.
 * Feature: UnitSync deploy control tower — artifact split.
 */
import { tagPrefix } from './docker.js';
import { taggableRefOf } from './source-ref.js'; // moved here in this task (see plan note)
import type { SourceRef } from './source-ref.js';
import type { FrontendAppKey, EnvKey } from '../config/environments.js';
import type { BuildIdentityEnv } from './deployment-env.js';

/** The S3 key for a frontend artifact: frontend/<app>/<slug>-<sha7>-<env>.tar.gz.
 *  The <slug>-<sha7> stem matches the sibling backend image tag (tagPrefix + the
 *  same 7-char sha) so an artifact and its image share a greppable identity. */
export function artifactKey(app: FrontendAppKey, ref: SourceRef, sha: string, env: EnvKey): string {
  return `frontend/${app}/${tagPrefix(taggableRefOf(ref))}-${sha.slice(0, 7)}-${env}.tar.gz`;
}

export interface ArtifactMetadata {
  readonly 'uct-source-ref': string;
  readonly 'uct-commit-sha': string;
  readonly 'uct-version': string;
  readonly 'uct-built-at': string;
  readonly 'uct-built-by': string;
}

/** Provenance stamped on the S3 object — read back by the deploy/rollback picker
 *  (so rows show version + built-at) and applied to index.html at deploy time. */
export function artifactMetadata(
  idEnv: BuildIdentityEnv,
  builtAtIso: string,
  builtBy: string,
): ArtifactMetadata {
  return {
    'uct-source-ref': idEnv.UNITSYNC_SOURCE_REF,
    'uct-commit-sha': idEnv.UNITSYNC_COMMIT_SHA,
    'uct-version': idEnv.UNITSYNC_VERSION,
    'uct-built-at': builtAtIso,
    'uct-built-by': builtBy,
  };
}
```

> Move `taggableRefOf` from `commands/build.ts:55-69` into `src/build/source-ref.ts` (export it there), and change `commands/build.ts` to import it from `./source-ref.js` (or re-export). Update the `Consumers:` header of `docker.ts` to add `build/frontend-artifact.ts`, and `source-ref.ts`/`deployment-env.ts`/`environments.ts` headers to add it too if the gate flags them.

- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green** (resolve all header-consumers + any import-cycle from moving `taggableRefOf`)
- [ ] **Step 6: Commit**

```bash
git add src/build/frontend-artifact.ts src/build/source-ref.ts src/commands/build.ts src/build/docker.ts tests/frontend-artifact.test.ts
git commit -m "feat(build): artifact key + provenance-metadata helpers"
```

---

## Task 4: packArtifact — tar the output dir to a Buffer

**Files:**
- Modify: `src/build/frontend-artifact.ts` (add `packArtifact`)
- Test: `tests/frontend-artifact.test.ts` (add a real-tar round-trip)

**Interfaces:**
- Produces: `function packArtifact(outDir: string): Promise<Buffer>` — runs `tar -czf - -C <outDir> .` capturing stdout as a gzipped tar Buffer. Uses `spawn` (mirrors `docker.ts::run`), no temp file needed (stream stdout to a buffer).

- [ ] **Step 1: Write the failing test** (real tar; create a temp dir, pack it, assert non-empty gzip + that `tar -tzf` lists the file)

```ts
// tests/frontend-artifact.test.ts — ADD
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { packArtifact } from '../src/build/frontend-artifact.js';

describe('packArtifact', () => {
  it('produces a gzipped tar of the output dir contents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-pack-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html>hi</html>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');

    const buf = await packArtifact(dir);
    assert.ok(buf.length > 0, 'tar buffer must be non-empty');
    // gzip magic bytes 0x1f 0x8b
    assert.equal(buf[0], 0x1f);
    assert.equal(buf[1], 0x8b);
    // untar the buffer and confirm the entries are present + flat (paths relative to dir)
    const listed = spawnSync('tar', ['-tzf', '-'], { input: buf, encoding: 'utf8' }).stdout;
    assert.match(listed, /(^|\n)\.?\/?index\.html(\n|$)/);
    assert.match(listed, /assets\/app\.js/);
  });
});
```

- [ ] **Step 2: Run → FAIL** (`packArtifact` not defined)
- [ ] **Step 3: Implement**

```ts
// src/build/frontend-artifact.ts — ADD
import { spawn } from 'node:child_process';

/** Tar+gzip the built output dir into a Buffer (streamed via `tar -czf -`, no
 *  temp file). `-C outDir .` yields a flat archive of the dir's contents (the
 *  same tree syncDir uploads), so the consumer's `tar -xzf` restores it 1:1. */
export function packArtifact(outDir: string): Promise<Buffer> {
  return new Promise((res, rej) => {
    const child = spawn('tar', ['-czf', '-', '-C', outDir, '.'], {
      stdio: ['inherit', 'pipe', 'inherit'],
    });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', rej);
    child.on('close', (code) =>
      code === 0 ? res(Buffer.concat(chunks)) : rej(new Error(`tar exited ${code}`)),
    );
  });
}
```

- [ ] **Step 4: Run → PASS** (real `tar` — established repo precedent for real-subprocess tests, e.g. docker-run-online used real `node`)
- [ ] **Step 5: `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/build/frontend-artifact.ts tests/frontend-artifact.test.ts
git commit -m "feat(build): packArtifact — tar+gzip the frontend output dir to a Buffer"
```

---

## Task 5: uploadArtifact — PutObject to the shared bucket

**Files:**
- Modify: `src/build/frontend-artifact.ts` (add `uploadArtifact`)
- Test: `tests/frontend-artifact.test.ts` (stubbed S3)

**Interfaces:**
- Consumes: `AwsClients` from `../aws/clients.js`; `ARTIFACTS_BUCKET` from `../config/shared.js`; `ArtifactMetadata`; `PutObjectCommand` from `@aws-sdk/client-s3`.
- Produces: `function uploadArtifact(clients: AwsClients, key: string, body: Buffer, metadata: ArtifactMetadata): Promise<void>` — one `PutObject` to `ARTIFACTS_BUCKET` with `Body`, `Metadata`, `ContentType: 'application/gzip'`.

- [ ] **Step 1: Write the failing test** (stub `clients.s3.send`, assert the PutObject targets ARTIFACTS_BUCKET with the key + metadata)

```ts
// tests/frontend-artifact.test.ts — ADD
import { uploadArtifact } from '../src/build/frontend-artifact.js';
import { ARTIFACTS_BUCKET } from '../src/config/shared.js';

describe('uploadArtifact', () => {
  it('PutObjects the tar to the shared artifacts bucket with metadata', async () => {
    let captured: Record<string, unknown> | null = null;
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'PutObjectCommand') captured = cmd.input;
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    const md = {
      'uct-source-ref': 'develop',
      'uct-commit-sha': 'abc123f',
      'uct-version': '1.4.0',
      'uct-built-at': '2026-07-09T00:00:00.000Z',
      'uct-built-by': 'sandjaie',
    };
    await uploadArtifact(clients, 'frontend/platform/develop-abc123f-staging.tar.gz', Buffer.from('x'), md);
    assert.ok(captured);
    assert.equal((captured as Record<string, unknown>).Bucket, ARTIFACTS_BUCKET);
    assert.equal((captured as Record<string, unknown>).Key, 'frontend/platform/develop-abc123f-staging.tar.gz');
    assert.deepEqual((captured as Record<string, unknown>).Metadata, md);
  });
});
```

- [ ] **Step 2: Run → FAIL**
- [ ] **Step 3: Implement**

```ts
// src/build/frontend-artifact.ts — ADD
import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { AwsClients } from '../aws/clients.js';
import { ARTIFACTS_BUCKET } from '../config/shared.js';

/** Upload the tar to the shared artifacts bucket. Reached by name via the env's
 *  own S3 client — cross-account access is gated by the bucket resource policy
 *  (the ECR-push analog), no AssumeRole. */
export async function uploadArtifact(
  clients: AwsClients,
  key: string,
  body: Buffer,
  metadata: ArtifactMetadata,
): Promise<void> {
  await clients.s3.send(
    new PutObjectCommand({
      Bucket: ARTIFACTS_BUCKET,
      Key: key,
      Body: body,
      ContentType: 'application/gzip',
      Metadata: { ...metadata },
    }),
  );
}
```

> Update `clients.ts` and `config/shared.ts` Consumers headers to add `build/frontend-artifact.ts`.

- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/build/frontend-artifact.ts src/aws/clients.ts src/config/shared.ts tests/frontend-artifact.test.ts
git commit -m "feat(build): uploadArtifact — PutObject the tar to the shared bucket"
```

---

## Task 6: Reroute the frontend build through buildFrontendApp + delete the dead builder

**Files:**
- Modify: `src/commands/build.ts` (`buildTargetsForSelection` frontend loop; `BuildResult` type; threads an `envKey`)
- Modify: `src/build/frontends.ts` (DELETE `TARGETS`, `buildFrontendTargets`, `FrontendTarget`, `FrontendBuildTarget`, `FrontendBuildResult`; re-source `frontendLabel`)
- Test: `tests/build.test.ts` (adapt existing frontend-build assertions to the new path)

**Interfaces:**
- The frontend build now routes through `buildFrontendApp(root, frontendApp(env, key)!, sourceRefToBuildEnv(sourceRef, root), onLine)`. This requires the env's `FrontendApp` config → so `buildTargetsForSelection` needs the env already (it has `env: EnvConfig`, but the ARTIFACT env is the CHOSEN env, which for Steps 0–2 is `env` itself since only staging exists — pass `env`/its key through; see Task 7 for the shell env-picker that will make this an explicit choice).
- `BuildResult.frontends` element becomes `{ target: FrontendAppKey; outputDir: string }` (was `FrontendBuildResult`). Define a local `FrontendBuildOutput` type or reuse an object shape.
- `frontendLabel` currently reads `TARGETS` — re-source it from a small `const FRONTEND_LABELS: Record<FrontendAppKey, string>` or from `frontendApp(env,key)` (no label field — so keep a tiny label map).

- [ ] **Step 1: Write/adapt the failing test**

Read `tests/build.test.ts` first (`grep -n "frontend\|buildTargetsForSelection\|buildFrontendTargets" tests/build.test.ts`). Adapt any test that asserted the old `buildFrontendTargets` path to assert the new `buildFrontendApp` path. Add a test that a frontend target in `buildTargetsForSelection` produces a `frontends[]` entry with `{ target, outputDir }` and that `docs` (unprovisioned in staging) is skipped/handled. If the existing build test stubs npm, keep that pattern.

- [ ] **Step 2: Run → FAIL** (until the reroute compiles)
- [ ] **Step 3: Implement the reroute**

In `src/commands/build.ts` `buildTargetsForSelection`, replace the frontend loop (lines 159-174) so each frontend target builds via `buildFrontendApp` with the app's config resolved from the env:

```ts
// src/commands/build.ts — inside buildTargetsForSelection, the frontend loop
const root = await materializeSourceRef(sourceRef);
const frontends: { target: FrontendAppKey; outputDir: string }[] = [];
const frontendOpensStage = frontendTargets.length > 0 && backendTargets.length === 0;
if (frontendOpensStage) reporter.stageStart('build', 'Building frontend artifact(s) locally');
for (const target of frontendTargets) {
  const app = frontendApp(env, target);
  if (!app) {
    // Not provisioned in this env (e.g. docs on staging) — skip with a note.
    reporter.stageDetail('build', [`${frontendLabel(target)} not provisioned for ${env.key} — skipped`]);
    continue;
  }
  reporter.stageProgress('build', `Building ${frontendLabel(target)} locally`);
  try {
    const outputDir = await buildFrontendApp(
      root,
      app,
      sourceRefToBuildEnv(sourceRef, root),
      (l) => reporter.stageLog('build', l),
    );
    frontends.push({ target, outputDir });
    reporter.stageDetail('build', [`${frontendLabel(target)} built ✔`]);
  } catch (e) {
    reporter.stageFailed('build', `${frontendLabel(target)} build failed: ${(e as Error).message}`);
    throw e;
  }
}
if (frontendOpensStage) reporter.stageDone('build', 'Frontend artifact(s) built ✔');
```

Change the `frontendTargets` filter's type to `FrontendAppKey` and the `BuildResult.frontends` type accordingly. In `src/build/frontends.ts`, DELETE `TARGETS` (34-53), `buildFrontendTargets` (139-162), `FrontendTarget`/`FrontendBuildTarget`/`FrontendBuildResult` types, and re-implement `frontendLabel` from a small label map:

```ts
// src/build/frontends.ts — replace frontendLabel + the deleted table
import type { FrontendAppKey } from '../config/environments.js';
const FRONTEND_LABELS: Record<FrontendAppKey, string> = { cac: 'CAC', platform: 'Platform Admin', docs: 'Docs' };
export function frontendLabel(target: FrontendAppKey): string {
  return FRONTEND_LABELS[target];
}
```

Fix all `FrontendBuildTarget`/`FrontendBuildResult` references (in `build.ts` imports/types, `Shell.tsx`'s build-result rendering which reads `built.frontends.map(b => b.target/b.outputDir)` — that shape is preserved, so it still compiles).

- [ ] **Step 4: Run → PASS** (build test green; `docs` skip handled)
- [ ] **Step 5: `npm run verify` → green** (grep for any remaining `buildFrontendTargets`/`TARGETS`/`FrontendBuildTarget` references and remove; header-consumers on frontends.ts/build.ts)
- [ ] **Step 6: Commit**

```bash
git add src/commands/build.ts src/build/frontends.ts tests/build.test.ts
git commit -m "refactor(build): route frontend build through buildFrontendApp; delete dead TARGETS/buildFrontendTargets"
```

---

## Task 7: Build flow gains an env picker (Source → Env → Apps) + thread envKey

**Files:**
- Modify: `src/ui/shell/Shell.tsx` (`onMenuPick`, `resolveSourceRefValue`, `onEnvPick`, `onBuildTargetsPick`, `FlowState`, `ResolvedAction`, `runBuild`, the `case 'env'`/build render, and the `screen-stack.ts` `env` screen supports both flows already)
- (Ink wiring — covered by typecheck/build + manual smoke.)

**Interfaces:**
- `FlowState` gains `readonly envKey?: EnvKey`.
- `ResolvedAction`'s `build` variant gains `readonly envKey: EnvKey`.
- `onEnvPick` changes to `(key: string) => void` and stores the key (validates it's an `EnvKey`).
- `runBuild(clients, env, sourceRef, targets, envKey)` — passes the chosen env to `buildTargetsForSelection` (for Steps 0–2, `resolveEnv(envKey)` is the same `env` since only staging exists; but thread it so the producer keys the artifact by the chosen env).

- [ ] **Step 1: Route build through the env screen**

In `onMenuPick` (Shell.tsx:245-254): build should push `sourceRef` (like today), but `resolveSourceRefValue` must then push `env` (not `buildTargets`) for build too. And the local-override short-circuit for build should push `env` first. Change:

```ts
// onMenuPick local-override branch (line 250):
if (usingLocalOverride) {
  setFlow({ next, sourceRef: { kind: 'local', path: localPath } });
  dispatch({ kind: 'push', screen: { kind: 'env' } });  // env for build AND deploy now
  return;
}
```

```ts
// resolveSourceRefValue (line 269): both build and deploy go to env now
setFlow((f) => ({ ...f, sourceRef: ref }));
dispatch({ kind: 'push', screen: { kind: 'env' } });
```

- [ ] **Step 2: Capture the env key + route env→buildTargets for build**

```ts
// onEnvPick (line 280) — now takes the key and stores it; routes per flow
const onEnvPick = (key: string): void => {
  const envKey = (key === 'production' ? 'production' : 'staging') as EnvKey;
  setFlow((f) => ({ ...f, envKey }));
  if (flow.next === 'build') dispatch({ kind: 'push', screen: { kind: 'buildTargets' } });
  else if (flow.next === 'migrate') dispatch({ kind: 'push', screen: { kind: 'confirm' } });
  else dispatch({ kind: 'push', screen: { kind: 'deployPlan' } });
};
```

Update the `case 'env'` render to pass `onEnvPick` (it already does; EnvScreen already calls `onPick(row.id)`). Disabled envs (production) are non-selectable already.

- [ ] **Step 3: Thread envKey through the build resolve → runBuild**

```ts
// onBuildTargetsPick (line 291)
const onBuildTargetsPick = (targets: BuildTargetKey[]): void => {
  if (!flow.sourceRef || !flow.envKey) return;
  onResolve({ kind: 'build', sourceRef: flow.sourceRef, targets, envKey: flow.envKey });
};
```

Add `envKey` to `ResolvedAction`'s build variant and `FlowState`. In `runShell`'s `case 'build':`, pass `action.envKey` to `runBuild`. Update `runBuild` signature + its `buildTargetsForSelection` call to pass the chosen env (`resolveEnv(envKey)`).

- [ ] **Step 4: Verify build + typecheck**

Run: `npm run typecheck && npm run build`

- [ ] **Step 5: `npm run verify` → green + manual smoke**

Run `npm run dev`, walk Menu → Build → Source → **Env** → Apps → build; confirm the env screen appears in the Build flow and Esc/← back works.

- [ ] **Step 6: Commit**

```bash
git add src/ui/shell/Shell.tsx
git commit -m "feat(ui): Build flow gains an env picker (Source → Env → Apps); thread envKey"
```

---

## Task 8: Wire tar+upload into the producer

**Files:**
- Modify: `src/commands/build.ts` (`buildTargetsForSelection` — after each frontend `buildFrontendApp`, pack + upload; needs `clients`, `envKey`, the identity env, and the sha)
- Test: `tests/build.test.ts` (stub S3, assert a PutObject to ARTIFACTS_BUCKET with the right key after a frontend build)

**Interfaces:**
- `buildTargetsForSelection` must know the chosen `EnvKey` (add a param `envKey: EnvKey`, threaded from `runBuild`/command mode). It computes the artifact key + metadata and calls `packArtifact` + `uploadArtifact` after each frontend build.
- The sha: for a backend build, `backendBuild?.gitSha`; for frontend-only, derive from `sourceRefToBuildEnv(sourceRef, root).UNITSYNC_COMMIT_SHA`. Use the identity env's `UNITSYNC_COMMIT_SHA` as the artifact sha (consistent with the stamp).
- `built-by`: `os.userInfo().username` (mirror `audit.ts`'s `safeUsername`). `built-at`: an ISO timestamp — **NOTE:** the plan can't call `Date.now()` inside a workflow script, but this is production code (not a workflow script) so `new Date().toISOString()` is fine here.

- [ ] **Step 1: Write the failing test**

```ts
// tests/build.test.ts — ADD (stub S3, run buildTargetsForSelection for a frontend target, assert PutObject)
// Stub npm (frontend build) to a no-op success + stub clients.s3.send to capture PutObject Keys.
// Assert: after building 'platform' for env 'staging', a PutObject to ARTIFACTS_BUCKET
// with Key matching /^frontend\/platform\/.*-staging\.tar\.gz$/ was made.
```

> Read the existing `tests/build.test.ts` frontend test to reuse its npm-stub + materialize-stub setup. If it shells to real npm, the artifact upload test may need the same real-ish setup — prefer stubbing at the `buildFrontendApp`/`packArtifact` seam if the existing test does, OR add a focused test that stubs `clients.s3.send` and a fake outDir. Keep it deterministic.

- [ ] **Step 2: Run → FAIL**
- [ ] **Step 3: Implement** — in the frontend loop (Task 6's code), after `frontends.push({ target, outputDir })`:

```ts
// src/commands/build.ts — after a successful frontend buildFrontendApp
const idEnv = sourceRefToBuildEnv(sourceRef, root);
const sha = idEnv.UNITSYNC_COMMIT_SHA;
const key = artifactKey(target, sourceRef, sha, envKey);
reporter.stageProgress('build', `Packing ${frontendLabel(target)} artifact → ${key}`);
const buf = await packArtifact(outputDir);
await uploadArtifact(clients, key, buf, artifactMetadata(idEnv, new Date().toISOString(), safeUsername()));
reporter.stageDetail('build', [`${frontendLabel(target)} artifact uploaded (${(buf.length / 1e6).toFixed(1)} MB) ✔`]);
```

Add `envKey: EnvKey` param to `buildTargetsForSelection` (thread from `runBuild` + `index.ts` command-mode `build` case — pass `env.key as EnvKey`). Import `artifactKey`, `artifactMetadata`, `packArtifact`, `uploadArtifact` from `../build/frontend-artifact.js`; `safeUsername` from `../audit.js` (or replicate via `os.userInfo().username`).

- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/commands/build.ts tests/build.test.ts
git commit -m "feat(build): pack + upload each frontend build as a per-env S3 artifact"
```

**End of Step 1 (producer). `uct build` now writes per-env tars to S3.**

---

## Task 9: getObject helper + listArtifacts

**Files:**
- Create: `src/aws/artifacts.ts`
- Modify: `src/aws/s3.ts` (add `GetObjectCommand` import + `getObjectBuffer` helper) OR put getObject in artifacts.ts
- Test: `tests/artifacts.test.ts`

**Interfaces:**
- Produces:
  - `interface ArtifactRow { readonly key: string; readonly app: FrontendAppKey; readonly version: string | null; readonly builtAt: Date | undefined; readonly env: string }`
  - `function listArtifacts(clients: AwsClients, app: FrontendAppKey, env: EnvKey, limit?: number): Promise<ArtifactRow[]>` — `ListObjectsV2` under `frontend/<app>/`, filter keys ending `-<env>.tar.gz`, sort by `LastModified` desc, take last N (default 10), `HeadObject` each for `uct-version`/`uct-built-at`, return rows.

- [ ] **Step 1: Write the failing test** (stub ListObjectsV2 → keys+LastModified, HeadObject → metadata; assert rows sorted newest-first, filtered by env, capped)

```ts
// tests/artifacts.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listArtifacts } from '../src/aws/artifacts.js';

describe('listArtifacts', () => {
  it('lists env-filtered artifacts newest-first with metadata', async () => {
    const older = new Date('2026-07-01T00:00:00Z');
    const newer = new Date('2026-07-08T00:00:00Z');
    const fakeSend = (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (cmd.constructor.name === 'ListObjectsV2Command') {
        return Promise.resolve({
          Contents: [
            { Key: 'frontend/platform/develop-aaa1111-staging.tar.gz', LastModified: older },
            { Key: 'frontend/platform/develop-bbb2222-staging.tar.gz', LastModified: newer },
            { Key: 'frontend/platform/develop-ccc3333-production.tar.gz', LastModified: newer }, // wrong env → filtered
          ],
          IsTruncated: false,
        });
      }
      if (cmd.constructor.name === 'HeadObjectCommand') {
        const key = cmd.input.Key as string;
        return Promise.resolve({ Metadata: { 'uct-version': key.includes('bbb') ? '1.4.0' : '1.3.0' }, LastModified: key.includes('bbb') ? newer : older });
      }
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    const rows = await listArtifacts(clients, 'platform', 'staging');
    assert.equal(rows.length, 2); // production one filtered out
    assert.equal(rows[0].key, 'frontend/platform/develop-bbb2222-staging.tar.gz'); // newest first
    assert.equal(rows[0].version, '1.4.0');
  });
});
```

- [ ] **Step 2: Run → FAIL**
- [ ] **Step 3: Implement** `src/aws/artifacts.ts` with the standard header. `listArtifacts` uses the `ListObjectsV2` pagination loop from `s3.ts:131-139` (prefix `frontend/${app}/`), filters `key.endsWith(`-${env}.tar.gz`)`, sorts by `LastModified` desc, slices to `limit`, `HeadObject`s each (reuse `headObject` from `s3.ts`) for `metadata['uct-version']`. (Metadata keys come back lowercased/un-prefixed — `uct-version` is correct.)

- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/aws/artifacts.ts src/aws/s3.ts tests/artifacts.test.ts
git commit -m "feat(aws): listArtifacts — list + head env-filtered frontend artifacts"
```

---

## Task 10: downloadAndUnpack — GetObject + tar -xzf → outDir

**Files:**
- Modify: `src/aws/artifacts.ts` (add `downloadAndUnpack`)
- Test: `tests/artifacts.test.ts` (round-trip: pack a dir → stub GetObject to return that buffer → downloadAndUnpack → assert files restored)

**Interfaces:**
- Produces: `function downloadAndUnpack(clients: AwsClients, key: string): Promise<string>` — `GetObject` from `ARTIFACTS_BUCKET`, get the body as bytes (`await out.Body.transformToByteArray()`), write to a temp file (or pipe), `tar -xzf` into a fresh `mkdtemp` dir, return that dir. Caller owns cleanup (or return a `{ dir, cleanup }` — pick one; simplest: return dir, and the deploy fn wraps in try/finally `rm`).

- [ ] **Step 1: Write the failing test**

```ts
// tests/artifacts.test.ts — ADD (round-trip against real tar)
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packArtifact } from '../src/build/frontend-artifact.js';
import { downloadAndUnpack } from '../src/aws/artifacts.js';

describe('downloadAndUnpack', () => {
  it('GetObjects and untars a real tar buffer back to files', async () => {
    const src = mkdtempSync(join(tmpdir(), 'uct-art-src-'));
    writeFileSync(join(src, 'index.html'), '<html>art</html>');
    mkdirSync(join(src, 'assets'));
    writeFileSync(join(src, 'assets', 'a.js'), 'X');
    const buf = await packArtifact(src);

    const fakeSend = (cmd: { constructor: { name: string } }) => {
      if (cmd.constructor.name === 'GetObjectCommand') {
        return Promise.resolve({ Body: { transformToByteArray: async () => new Uint8Array(buf) } });
      }
      return Promise.resolve({});
    };
    const clients = { s3: { send: fakeSend } } as never;
    const outDir = await downloadAndUnpack(clients, 'frontend/platform/develop-abc123f-staging.tar.gz');
    assert.ok(existsSync(join(outDir, 'index.html')));
    assert.equal(readFileSync(join(outDir, 'index.html'), 'utf8'), '<html>art</html>');
    assert.ok(existsSync(join(outDir, 'assets', 'a.js')));
  });
});
```

- [ ] **Step 2: Run → FAIL**
- [ ] **Step 3: Implement** — GetObject (add `GetObjectCommand` import), `transformToByteArray`, write to a temp file, `spawn('tar', ['-xzf', tarFile, '-C', outDir])`, return outDir. Mirror `docker.ts`'s `mkdtemp(join(tmpdir(),'uct-artifact-'))` + `run`-style spawn.

- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/aws/artifacts.ts tests/artifacts.test.ts
git commit -m "feat(aws): downloadAndUnpack — GetObject + untar an artifact to a dir"
```

---

## Task 11: deployFrontendFromArtifact — reuse sync/invalidate/audit

**Files:**
- Modify: `src/commands/deploy-frontend.ts` (add `deployFrontendFromArtifact`, ALONGSIDE the existing `deployFrontends` — do not replace it)
- Test: `tests/deploy-frontend.test.ts` (stub S3/CloudFront; assert sync+invalidate happen from an unpacked artifact, no build)

**Interfaces:**
- Produces: `function deployFrontendFromArtifact(clients: AwsClients, env: EnvConfig, args: { app: FrontendAppKey; artifactKey: string }, deps?: { reporter?: DeployReporter }): Promise<FrontendDeployResult>` — gate + preflight (assertAccount/headBucket/assertDistribution, SAME as deployFrontends) → `downloadAndUnpack(clients, artifactKey)` → read the artifact's `uct-version` from its S3 metadata (`headObject(ARTIFACTS_BUCKET, artifactKey)`) for the `index.html` stamp → `syncDir(clients, {dir: outDir, bucket: app.bucket}, {indexMetadata})` → `invalidateIndex`. Returns the same `FrontendDeployResult` shape. Wrap the temp dir in try/finally cleanup.

- [ ] **Step 1: Write the failing test** — stub `listArtifacts`/GetObject/sync/invalidate; assert the flow downloads+syncs the artifact (no `buildFrontendApp` call), and the `uct-version` from artifact metadata is passed to syncDir's indexMetadata.

- [ ] **Step 2: Run → FAIL**
- [ ] **Step 3: Implement** — mirror `deployFrontends`'s gate/preflight/sync/invalidate (lines 45-142) but replace the build block (89-106) with `downloadAndUnpack` + metadata read. Reuse `syncDir`, `invalidateIndex`, `assertAccount`, `headBucket`, `assertDistribution`, `frontendApp`, `callerReference` verbatim.

- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/commands/deploy-frontend.ts tests/deploy-frontend.test.ts
git commit -m "feat(deploy): deployFrontendFromArtifact — sync+invalidate from a pulled artifact (no rebuild)"
```

---

## Task 12: Artifact picker + a gated "deploy from artifact" menu path

**Files:**
- Modify: `src/aws/artifacts.ts` (add `artifactPickerRows(rows: ArtifactRow[]): PickerRow[]`)
- Modify: `src/ui/shell/Shell.tsx` + `screen-stack.ts` (a new deploy-from-artifact flow behind a menu choice; default deploy flow untouched)
- Test: `tests/artifacts.test.ts` (`artifactPickerRows` pure test)

**Interfaces:**
- `artifactPickerRows(rows): PickerRow[]` — `id`=key, `label`=`${app} · ${version ?? key-stem} (${sha7})`, `badges`=[`built ${relativeAge}`, env], newest-first, all `selectable:true` (rollback's LIVE-lock is Step 3, out of scope here), first `selected`.
- Shell: add a menu entry or a deploy-target choice "Deploy frontend from artifact" that: pick app → pick env → `listArtifacts` → `artifactPickerRows` → `runListPicker` → `deployFrontendFromArtifact`. Empty list → a clear message (the "Go to Build" handoff is Step 4 — here just report "no artifacts; run build first"). This path is NEW and additive; the existing rebuild-at-deploy frontend path stays the default.

- [ ] **Step 1: Write the failing test** for `artifactPickerRows` (pure — assert row shape, newest-first, legible label, no bare hash).
- [ ] **Step 2: Run → FAIL**
- [ ] **Step 3: Implement** `artifactPickerRows` (reuse `relativeAge` from `snapshot-diff.ts` or `rollback.ts`), then wire the shell flow (new screen(s) + dispatch to `deployFrontendFromArtifact`). Keep the wiring minimal and gated; the ink screens are typecheck/build-covered.
- [ ] **Step 4: Run → PASS + `npm run typecheck && npm run build`**
- [ ] **Step 5: `npm run verify` → green + manual smoke** (deploy-from-artifact picks a Step-1 artifact on staging; diff served index.html stamp + assets vs a rebuild — must match)
- [ ] **Step 6: Commit**

```bash
git add src/aws/artifacts.ts src/ui/shell/Shell.tsx src/ui/shell/screen-stack.ts tests/artifacts.test.ts
git commit -m "feat(ui): artifact picker + gated deploy-from-artifact path (default flow untouched)"
```

---

## Task 13: Final verification + PR

**Files:** none.

- [ ] **Step 1: Full `npm run verify` → green.**
- [ ] **Step 2: Manual staging round-trip:**
  - `uct build` (platform, staging) → confirm `frontend/platform/<slug>-<sha7>-staging.tar.gz` appears in S3 with metadata (`aws s3api head-object`).
  - Deploy-from-artifact (the new path) → diff the served `index.html` `uct-version` stamp + `assets/` listing against a rebuild-at-deploy of the same ref → must match (proves the artifact path is behavior-identical).
  - Confirm the existing rebuild-at-deploy path + command mode (`uct deploy --ci`) are unchanged.
- [ ] **Step 3: (Optional intermediate PR)** Steps 0–2 are a coherent, shippable slice (producer + gated consumer). The controller MAY open a PR here and continue Steps 3–5 on top, OR carry all of 0–5 in one branch. Default: continue in the same branch through Step 5, one PR at the end. If splitting, this is the natural cut.

---

## STEP 3 — Artifact-based frontend rollback

## Task 14: LIVE detection + rollback picker rows

**Files:**
- Modify: `src/aws/artifacts.ts` (add `liveArtifactKey` + extend `artifactPickerRows` to lock the LIVE row)
- Test: `tests/artifacts.test.ts`

**Interfaces:**
- Produces:
  - `function liveArtifactKey(rows: ArtifactRow[], liveVersion: string | null): string | null` — the key of the row whose `version` matches the currently-live `index.html` `uct-version`, or null.
  - `function rollbackArtifactRows(rows: ArtifactRow[], liveKey: string | null, nowMs: number): PickerRow[]` — like `artifactPickerRows` but the live row gets a `LIVE` badge + `selectable:false` (mirrors `rollbackPickerRows` in `rollback.ts:60-73`); newest non-live pre-selected.
- Consumes: the live version comes from `headObject(clients, app.bucket, 'index.html')` on the ENV bucket (`metadata['uct-version']`) — the same read `status` uses.

- [ ] **Step 1: Write the failing test** — assert the matching row is LIVE+locked, non-matching rows selectable, newest non-live preselected.

```ts
// tests/artifacts.test.ts — ADD
import { liveArtifactKey, rollbackArtifactRows } from '../src/aws/artifacts.js';
describe('rollback artifact rows', () => {
  const rows = [
    { key: 'k-new', app: 'platform' as const, version: '1.4.0', builtAt: new Date('2026-07-08'), env: 'staging' },
    { key: 'k-old', app: 'platform' as const, version: '1.3.0', builtAt: new Date('2026-07-01'), env: 'staging' },
  ];
  it('locks the LIVE row and preselects the newest non-live', () => {
    assert.equal(liveArtifactKey(rows, '1.4.0'), 'k-new');
    const picker = rollbackArtifactRows(rows, 'k-new', Date.parse('2026-07-09'));
    const live = picker.find((r) => r.id === 'k-new')!;
    const other = picker.find((r) => r.id === 'k-old')!;
    assert.equal(live.selectable, false);
    assert.ok(live.badges.includes('LIVE'));
    assert.equal(other.selectable, true);
    assert.equal(other.selected, true); // newest non-live preselected
  });
});
```

- [ ] **Step 2: Run → FAIL**
- [ ] **Step 3: Implement** `liveArtifactKey` (match `version` === `liveVersion`) + `rollbackArtifactRows` (mirror `rollbackPickerRows`'s badge/lock/preselect logic from `rollback.ts:60-73`).
- [ ] **Step 4: Run → PASS**
- [ ] **Step 5: `npm run verify` → green**
- [ ] **Step 6: Commit**

```bash
git add src/aws/artifacts.ts tests/artifacts.test.ts
git commit -m "feat(aws): LIVE-artifact detection + locked rollback picker rows"
```

---

## Task 15: Frontend artifact rollback flow

**Files:**
- Modify: `src/ui/shell/Shell.tsx` (+ `screen-stack.ts` if a new screen kind is needed) — extend the `rollback` menu action to offer frontend rollback
- Modify: `src/commands/rollback.ts` (add `rollbackFrontendInteractive` or a small helper) — reuse the pattern of `rollbackBackendInteractive` (`rollback.ts:81-104`)
- Test: covered by the pure Task-14 helpers + typecheck/build (ink flow untested per convention)

**Interfaces:**
- The `rollback` action gains a backend-vs-frontend choice (a new small picker or menu entry). Frontend path: pick app → pick env → `listArtifacts` → read live version via `headObject(env-bucket, index.html)` → `liveArtifactKey` → `rollbackArtifactRows` → `runListPicker` → **`deployFrontendFromArtifact`** (Task 11, verbatim — rollback IS deploying an older artifact).
- No new deploy code — rollback calls the existing consumer.

- [ ] **Step 1: Read** `rollbackBackendInteractive` (`rollback.ts:81-104`) and how `runShell`'s `case 'rollback':` dispatches (Shell.tsx). Decide: a backend/frontend choice screen, or a `rollback` sub-menu.
- [ ] **Step 2: Implement** the frontend rollback flow: gather app+env, list, lock live, pick, call `deployFrontendFromArtifact({ app, artifactKey })`. If the picker is empty, report "no artifacts for this app+env — run build first".
- [ ] **Step 3: `npm run typecheck && npm run build` → clean.**
- [ ] **Step 4: `npm run verify` → green + manual smoke** (build A, then B; rollback to A; confirm A's `uct-version` stamp is live).
- [ ] **Step 5: Commit**

```bash
git add src/ui/shell/Shell.tsx src/ui/shell/screen-stack.ts src/commands/rollback.ts
git commit -m "feat(ui): frontend artifact rollback (pick older artifact → deployFrontendFromArtifact)"
```

---

## STEP 4 — UI hand-off + artifact path becomes primary

## Task 16: Empty-picker → "Go to Build" hand-off

**Files:**
- Modify: `src/ui/shell/Shell.tsx` (+ `screen-stack.ts`) — the empty-artifact case in the deploy-from-artifact flow navigates to the Build flow
- (Ink wiring — typecheck/build + smoke.)

**Interfaces:**
- When `listArtifacts(app, env)` returns empty in the deploy path: render a small prompt screen (new `emptyArtifact` screen kind or reuse `LoadingScreen`-style inert screen with two choices): **"Go to Build"** → navigates into the Build flow (pushes the build stack for this app+env), and **"Cancel"** → back. `deploy` NEVER builds inline — this is a UI navigation to the separate Build command.
- After the Build flow publishes an artifact, the operator returns to Deploy and the picker is populated. (Automatic return-to-deploy is nice-to-have; a manual re-entry is acceptable — note which you implement.)

- [ ] **Step 1: Implement** the empty-artifact prompt screen + the "Go to Build" navigation (push the build flow's stack: `sourceRef`/`env`/`buildTargets`, pre-seeded with the app+env if feasible). Keep strict separation: no `buildFrontendApp`/producer call in the deploy path — only a stack navigation.
- [ ] **Step 2: `npm run typecheck && npm run build` → clean.**
- [ ] **Step 3: `npm run verify` → green + smoke** (pick an app+env with no artifact → "Go to Build" navigates to Build; Cancel returns).
- [ ] **Step 4: Commit**

```bash
git add src/ui/shell/Shell.tsx src/ui/shell/screen-stack.ts
git commit -m "feat(ui): empty artifact picker → Go to Build hand-off (deploy never builds inline)"
```

---

## Task 17: Make the artifact path the default frontend deploy

**Files:**
- Modify: `src/ui/shell/Shell.tsx` (`runDeployOrMigrate` / the frontend deploy dispatch) — route the frontend deploy through the artifact path by default (pick artifact → `deployFrontendFromArtifact`) instead of the rebuild path
- Modify: `src/commands/deploy-orchestration.ts` `deployFrontendsIfSafe` — if this is where frontends deploy, switch the default to the artifact consumer (with the empty→Go-to-Build hand-off)
- Test: `tests/deploy-orchestration.test.ts` / `tests/deploy-frontend.test.ts` adapt

**Interfaces:**
- The interactive frontend deploy now: pick artifact (Task 12 flow) → `deployFrontendFromArtifact`, with empty→Go-to-Build (Task 16). The rebuild-at-deploy path (`deployFrontends` calling `buildFrontendApp`) is NO LONGER the default interactive frontend deploy — but is NOT deleted yet (Task 18/19).
- **Command mode caveat:** `uct deploy --ci` frontend behavior — decide whether command-mode frontend deploy also switches to artifact (needs an artifact to exist) or stays rebuild for CI. RECOMMEND: keep command-mode/`--ci` on the existing path for now (CI builds-and-deploys in one shot with no pre-existing artifact), and only the INTERACTIVE deploy defaults to artifact. Flag this split for the deploy-safety lane.

- [ ] **Step 1: Read** how `deployFrontendsIfSafe`/`runDeployOrMigrate` currently invoke the frontend deploy, and the command-mode path in `index.ts`.
- [ ] **Step 2: Implement** — interactive frontend deploy defaults to the artifact picker + `deployFrontendFromArtifact`; command-mode stays on `deployFrontends` (rebuild) unless an artifact is explicitly selected. Preserve the frontends-safe-to-run gate and audit.
- [ ] **Step 3: Adapt tests; `npm run verify` → green.**
- [ ] **Step 4: Smoke** — a plain interactive `uct deploy` of a frontend uses the artifact path; empty case hands off to Build.
- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(deploy): interactive frontend deploy defaults to the artifact path"
```

---

## STEP 5 — Delete the rebuild-at-deploy path

## Task 18: Remove build code from the frontend deploy path

**Files:**
- Modify: `src/commands/deploy-frontend.ts` — remove `buildFrontendApp` + `materializeSourceRef` + `frontendStampBody` from `deployFrontends` (or delete `deployFrontends` entirely if nothing but the removed default used it); the frontend deploy path imports ZERO build code
- Modify: any caller (`deploy-orchestration.ts`, `index.ts`) to route frontends only through `deployFrontendFromArtifact`
- Test: adapt/remove tests that exercised the rebuild-at-deploy path

**Interfaces:**
- After this task, `deployFrontendFromArtifact` is the ONLY frontend deploy path. `deployFrontends` (the rebuild version) is deleted or reduced to nothing. No `--rebuild` escape hatch. Command mode: if `--ci` frontend deploy stays rebuild-based, KEEP the minimum needed for CI and note it; else fully remove. **DECISION POINT for the controller/user:** does `uct deploy --ci` still need to build+deploy frontends in one shot (no pre-existing artifact), or does CI now build (publish artifact) then deploy (pull artifact) as two steps? If the former, `deployFrontends` (rebuild) must survive for command mode — then "delete the rebuild path" is scoped to the INTERACTIVE path only. Surface this to the user before deleting.

- [ ] **Step 1: Determine** (grep all callers of `deployFrontends`) what still needs the rebuild path. If command-mode/CI needs it, scope the deletion to the interactive default only and document why `deployFrontends` survives for `--ci`.
- [ ] **Step 2: Remove** the build imports/code from the interactive frontend deploy path; ensure the deploy path (interactive) imports zero build machinery.
- [ ] **Step 3: Add the `artifact` field** to `buildFrontendDeployAuditRecord` (the deployed artifact key), so the audit log records which artifact was deployed.
- [ ] **Step 4: `npm run verify` → green** (remove/adapt dead tests).
- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(deploy): remove rebuild-at-deploy from the interactive frontend path; audit the artifact key"
```

---

## Task 19: Final verification + PR (full artifact split)

**Files:** none.

- [ ] **Step 1: Full `npm run verify` → green.**
- [ ] **Step 2: Full staging lifecycle smoke:**
  - `uct build` (platform, staging) → artifact in S3.
  - Interactive `uct deploy` frontend → artifact path (no rebuild); empty case → Go-to-Build.
  - Build a second artifact; rollback to the first → its stamp is live.
  - `uct deploy --ci` (command mode) still works (rebuild or artifact per the Task 17/18 decision).
  - Backend deploy + command mode unchanged.
- [ ] **Step 3: Open the PR** — base develop, title "Artifact split (PR set 2): build→S3 artifacts, deploy-from-artifact, rollback, strict separation". Body: the 5 required lanes (deploy-safety is triggered — build/deploy paths changed), the lifecycle smoke, AWS impact = **Mutating** (S3 writes to the artifacts bucket + the env bucket/CloudFront as before), and the command-mode/`--ci` decision from Task 17/18.

---

## Self-Review

**Spec coverage (design §2a/§3/§5a/§8 Steps 0–5 + addendum):**
- Step 0 (config + tagPrefix export) → Tasks 1, 2. ✓
- Step 1 (producer: viteEnv reroute + env picker + tar + upload, delete dead builder) → Tasks 3–8. ✓
- Step 2 (consumer: list + download + deploy-from-artifact + picker) → Tasks 9–12. ✓
- Step 3 (rollback: LIVE-lock + rollback flow reusing the consumer) → Tasks 14, 15. ✓
- Step 4 (UI hand-off + artifact becomes primary) → Tasks 16, 17. ✓
- Step 5 (delete rebuild-at-deploy + artifact audit field) → Task 18. ✓
- Per-env key scheme, docs excluded, viteEnv via `buildFrontendApp`, cross-account=zero-code, stamp-moves-to-metadata → as before. ✓
- Strict separation ENFORCED by Step 5 (deploy imports zero build code, empty→Go-to-Build) → Tasks 16, 18. ✓

**Placeholder scan:** Tasks 1–14 have concrete code/tests. Tasks 15–18 (the ink-flow + delete tasks) describe exact dispatch/deletion changes with file:line refs and reuse-verbatim callouts; they carry two flagged DECISION POINTS (Task 17/18: does `uct deploy --ci` frontend stay rebuild-based for CI, or become build-then-deploy?) that the controller MUST surface to the user before deleting `deployFrontends`. These are honest decision gates, not placeholders.

**Type consistency:** `FrontendAppKey`/`EnvKey`, `artifactKey`, `ArtifactRow`/`artifactPickerRows`/`rollbackArtifactRows`, `deployFrontendFromArtifact` consistent across their tasks. `taggableRefOf` relocation (Task 3) flagged for cycle avoidance.

**Highest-risk tasks:** Task 6 (reroute + delete dead builder, touches build path), Task 8 (envKey threading + upload wiring), Task 17 (making artifact the DEFAULT frontend deploy — command-mode split), Task 18 (deleting the rebuild path — the DECISION POINT on whether `--ci` keeps it). Tasks 17–18 change deploy behavior → route through the deploy-safety lane, and surface the `--ci` decision to the user before Task 18 deletes anything.

**Sequencing / PR options:** Steps 0–2 (Tasks 1–13) are a self-contained shippable slice — the controller may PR there and continue, or carry all of 0–5 in one branch (default). Step 5's deletion must land LAST, after 1–4 are proven on staging. The backend deploy sequence is untouched throughout.

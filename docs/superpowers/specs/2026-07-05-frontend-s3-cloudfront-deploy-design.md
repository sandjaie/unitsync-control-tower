# Frontend S3 + CloudFront Deploy

Date: 2026-07-05
Status: Approved

Adds the missing half of the frontend pipeline to `uct`: today `uct build
--targets frontends` builds the CAC / Platform Admin / Docs bundles locally but
**does not deploy** them (`src/build/frontends.ts` header: "without attempting
S3/CloudFront deploy" — the path was infra-gated). The gating infra now exists
(S3 buckets + CloudFront distributions applied for CAC + Platform Admin), so
this design wires frontend **deploy** — build → S3 sync → CloudFront
invalidation — into the interactive Deploy flow, reusing the existing
source-ref picker and the live TUI panel.

## Problem

The three static frontends have no deploy path in `uct`. An operator can build
a local `dist/`, but shipping it to AWS still requires hand-run `aws s3 sync` +
`aws cloudfront create-invalidation` commands — exactly the CLI-text-parsing,
manual-mechanics class of work `uct` exists to replace with one typed SDK
implementation. Unlike the backend (Docker image → ECR digest → ECS revision),
frontends have **no artifact registry**: the build output is a local `dist/`,
and `VITE_*` values are baked into the JS at build time per-env, so a bundle
built once cannot be promoted across environments. That means "deploy" for a
frontend must always **rebuild** with the target env's `VITE_*` baked, then
upload — there is no "pick the latest build" step.

## Goals

- **Interactive Deploy** gains three frontend rows in the existing "What do you
  want to deploy?" checklist — `CAC (frontend)`, `Platform Admin (frontend)`,
  `Docs site (frontend)` — alongside the existing `Run DB migration` +
  `Deploy backend` rows, mirroring the Build checklist. Any combination of
  backend/migration/frontends can be ticked in one run.
- **Same source-ref picker as backend.** The frontends live in the same repo
  the backend builds from (`~/dev/unitsync` = `sandjaie/UnitSync`), so a
  frontend deploy shows the identical "Build unitsync-core from:" picker
  (develop tip / recent develop commits / release tags / master / custom /
  local working copy). The chosen ref is materialized into a worktree
  (`~/.uct/worktrees/<sha>`) via the existing `materializeSourceRef`, and the
  frontend build runs **inside that worktree** — so picking `v0.15.0` truly
  builds v0.15.0. If backend + a frontend are ticked together, they share ONE
  ref pick → one consistent stack version.
- **Deploy always rebuilds** the selected frontends with the env's `VITE_*`
  baked from config, then syncs. No reuse of a pre-existing `dist/`.
- **Per-app confirm gate** (defaults to No) lists, for each selected frontend:
  the build dir, the baked `VITE_*` values, the target S3 bucket, and the
  CloudFront distribution ID — so the operator visually verifies the target
  before a live mutation, the same safety the backend confirm already gives.
- **Live TUI panel** per app, in the tool's existing visual language: a
  bordered emerald panel with a `DEPLOY  build → sync → invalidate` stage
  tracker, a multi-line PREFLIGHT block, a SYNC block broken into
  assets / index.html / deleted-stale, a timestamped EVENTS log, the
  `updated / next` header, and the `Esc/q menu · Ctrl+C exit` footer folded
  into the bottom border. On success the tone flips emerald and a final
  summary prints each app's bucket + "invalidated /index.html" + its live URL.
- **S3 sync mechanics** (matching the app-repo GHA scaffold's §7.5): upload
  fingerprinted assets `Cache-Control: public, max-age=31536000, immutable`;
  upload `index.html` `Cache-Control: public, max-age=0, must-revalidate`;
  delete S3 keys no longer present in the new `dist/` (the `--delete`
  equivalent); then `CreateInvalidation` on `/index.html` only (fingerprinted
  assets never need invalidation; SPA 403/404 → `/index.html` is a CloudFront
  Function on the infra side).
- **Live permission preflight** before any upload: `assertAccount` (right AWS
  account) + `HeadBucket` on each target bucket + a CloudFront distribution
  reachability check. A missing IAM grant (`enable_frontend_deploy` not yet
  applied) fails here with an actionable message, never a half-synced bucket.
- **`uct build --targets frontends` is unchanged** — it stays build-only
  (produces local `dist/`, no upload, no confirm, no AWS). It is the local
  sanity-check path.

## Non-goals

- **No change to the backend deploy logic.** `deployBackend` / `migrateOnly`,
  every gate, the `DeployFailedStage` union, and `DeployResult` stay exactly as
  they are. Frontend deploy is a **separate** execution path that happens to
  share the source-ref picker and the checklist prompt.
- **Docs site is wired in code but not configured.** Its bucket + distribution
  are not applied yet, so `frontends.apps.docs` stays `undefined`. Selecting
  "Docs site" fails with a clear "not provisioned yet" message. When its infra
  lands it is a one-line config add — no code change.
- **Production stays out of scope.** `--env production` still throws (Phase E).
  These resources are staging-only.
- **No `--ci` frontend path in this change.** The interactive path is proven
  first (same discipline the backend deploy followed); a `uct deploy --ci`
  frontend wrapper is a later, separate step. Command-mode flag design for
  frontends is deferred — the operator uses the wizard (the primary interface).
- **No CloudFront config management.** Distributions, OAC, the SPA-fallback
  CloudFront Function, and TLS/DNS are owned by the infra repo. `uct` only
  uploads objects and creates invalidations.
- **No stale-asset garbage collection beyond `--delete`.** Removing keys absent
  from the current `dist/` is in scope; historical-version pruning is not.

## Architecture

Four units, each independently testable, following the repo's
`aws/` (SDK wrappers) / `build/` (artifact production) / `commands/`
(orchestration) / `ui/` (prompts + render) split.

### 1. Config — `src/config/environments.ts`

Restructure the flat `frontends` block into a per-app object map with a master
gate. AWS names + baked env values live only here (repo rule).

```ts
interface FrontendApp {
  readonly buildDir: string;      // 'community-admin' | 'platform-admin' | 'docs-site'
  readonly outputDir: string;     // 'dist' (Vite) | 'build' (Docusaurus)
  readonly bucket: string;
  readonly distributionId: string;
  readonly viteEnv: Readonly<Record<string, string>>;  // baked at build time
}

readonly frontends: {
  readonly deployEnabled: boolean;                 // master gate
  readonly apps: {
    readonly cac?: FrontendApp;
    readonly platform?: FrontendApp;
    readonly docs?: FrontendApp;                   // undefined — not provisioned
  };
};
```

Staging values:

```ts
frontends: {
  deployEnabled: true,
  apps: {
    cac: {
      buildDir: 'community-admin', outputDir: 'dist',
      bucket: 'example-stg-ap-south-1-s3-cac-gbl-01',
      distributionId: 'EEXAMPLECAC',
      viteEnv: {
        VITE_BASE_DOMAIN: 'stg.example.com',
        VITE_API_URL: 'https://api.stg.example.com',
      },
    },
    platform: {
      buildDir: 'platform-admin', outputDir: 'dist',
      bucket: 'example-stg-ap-south-1-s3-platform-admin-gbl-01',
      distributionId: 'EEXAMPLEPLATFORM',
      viteEnv: { VITE_API_URL: 'https://api.stg.example.com' },
    },
    docs: undefined,   // bucket/distribution not applied yet
  },
}
```

The current ~2 readers of `frontends.cacBucket` migrate to
`frontends.apps.cac?.bucket`.

### 2. AWS wrappers — `src/aws/s3.ts` + `src/aws/cloudfront.ts` (new)

Added to the `AwsClients` bundle in `src/aws/clients.ts` (`s3: S3Client`,
`cloudfront: CloudFrontClient`), pinned to the env profile like every other
client.

- `src/aws/s3.ts`
  - `syncDir(clients, { dir, bucket }) → { uploaded, deleted }`: walk the local
    `dir`; for each file compute the S3 key and upload with the right
    `CacheControl` + `ContentType` (fingerprinted asset → immutable; the entry
    HTML → no-cache); list existing bucket keys and `DeleteObjects` for any not
    in the new set. Pure-ish: takes a directory + bucket, returns counts.
  - `headBucket(clients, bucket) → void`: preflight reachability/permission
    probe; throws an actionable error on `AccessDenied`/`NotFound`.
- `src/aws/cloudfront.ts`
  - `invalidateIndex(clients, distributionId) → invalidationId`: one
    `CreateInvalidation` for `/index.html` (a caller-ref derived from the git
    SHA + a monotonic counter, since `Date.now()` is fine here — this isn't a
    workflow script).
  - `assertDistribution(clients, distributionId) → void`: `GetDistribution`
    reachability probe for preflight.

No CLI text parsing; typed SDK v3 only (repo rule).

### 3. Build with env injection — `src/build/frontends.ts`

Extend the existing module. Today `buildFrontendTargets` runs
`npm --prefix <dir> run build` with no env. Add a `viteEnv` parameter so the
per-env `VITE_*` from config is injected into the child process env (spread
over `process.env`) at build time. Build inside the **materialized worktree**
root (from `materializeSourceRef`), not `~/dev/unitsync` directly, so the
chosen ref is what actually builds. Returns each built app's absolute
`outputDir`.

### 4. Deploy orchestration — `src/commands/deploy-frontend.ts` (new)

`deployFrontends(clients, env, { apps, sourceRef, pruneKeep? }, deps)`:

For each selected app (that has a configured `FrontendApp`):

1. **Gate** — if `!env.frontends.deployEnabled`, refuse with a pointer to flip
   the flag once infra perms are applied. If the app's config entry is
   `undefined` (docs today), refuse with "not provisioned yet".
2. **Preflight** — `assertAccount` → `headBucket(bucket)` →
   `assertDistribution(distributionId)`. Any failure aborts before uploading.
3. **Build** — materialize the ref, `buildFrontendTargets` with the app's
   `viteEnv`, yielding `<worktree>/<buildDir>/<outputDir>`.
4. **Sync** — `syncDir` → immutable assets, no-cache index.html, delete stale.
5. **Invalidate** — `invalidateIndex(distributionId)`.

Returns a structured `FrontendDeployResult[]` (per app: ok, bucket,
distributionId, uploaded/deleted counts, invalidationId, or the failed stage).
Throws only on unexpected AWS errors; an expected preflight/gate refusal
returns `ok:false` with a reason, matching the backend command's shape.

Reported through the existing `DeployReporter` so it renders in the live Ink
panel (stages: `build → sync → invalidate`) interactively and as plain lines in
non-TTY, exactly like the backend deploy view. This requires adding `'sync'` and
`'invalidate'` to the closed `DeployStage` union in
`src/ui/deploy-view/reporter.ts` (today: `build | migrate | register | roll |
verify | smoke | prune`) — the same "a new stage is a visible, reviewable edit"
discipline the backend uses. The frontend panel renders only `build`/`sync`/
`invalidate`; backend stages are inert for a frontend-only run and vice versa.

### 5. Wizard + wiring — `src/ui/wizard.ts` + `src/index.ts`

- `DEPLOY_TARGET_OPTIONS` gains `cac` / `platform` / `docs` rows; the `docs`
  row is disabled/hinted "not provisioned yet".
- `pickDeployPlan()` return type extends to
  `{ deployBackend, runMigrate, frontends: FrontendAppKey[] }`.
- `confirmDeploy()` gains the per-app frontend detail block (build dir, baked
  VITE, bucket, distribution).
- `src/index.ts` `case 'deploy'`: after `resolveActionSourceRef` (already
  shared) and the plan pick, if `plan.frontends.length` run `deployFrontends`
  (in addition to / instead of `deployBackend`, per what was ticked). The
  source-ref is already resolved once and shared across backend + frontends.

## Error handling

- **Missing IAM grant** → caught at preflight `headBucket`/`assertDistribution`,
  before any upload. Message names the missing action + resource + the fix
  ("apply `enable_frontend_deploy` in the infra repo").
- **`deployEnabled: false`** → gate refusal with the flag pointer.
- **Unconfigured app (docs)** → "not provisioned yet" refusal.
- **Build failure** → the frontend's `npm run build` non-zero exit surfaces as
  a `build`-stage failure; nothing is uploaded.
- **Partial sync failure** → surfaced as a `sync`-stage failure with the count
  reached; `--delete` runs only after successful uploads so a failed run never
  deletes live keys it didn't replace.
- **Wrong AWS account** → `assertAccount` refuses (existing guard).
- Multi-app runs are **sequential**; one app's failure stops the run and
  reports which apps completed vs. did not (no partial-silent success).

## Testing

Follows the repo's pure-logic / thin-render discipline (render-only TUI files
are not unit-tested; logic is).

- `s3.ts` — key derivation, cache-header selection (asset vs index.html),
  content-type mapping, and the stale-delete set computation are unit-tested
  against a mocked `S3Client` (send stubbed). Covers: nested asset paths,
  an empty bucket (nothing to delete), and a bucket with extra stale keys.
- `cloudfront.ts` — caller-reference construction + the single-path invalidation
  payload, against a mocked `CloudFrontClient`.
- `build/frontends.ts` — `viteEnv` is passed into the child env; the build runs
  in the materialized worktree root, not `~/dev/unitsync`.
- `commands/deploy-frontend.ts` — the gate (`deployEnabled` false → refuse),
  the unconfigured-app refusal (docs), preflight-before-upload ordering
  (a failed `headBucket` means `syncDir` is never called), and the
  per-app result shape. AWS boundaries injected via `deps`.
- `wizard.ts` — `pickDeployPlan` maps ticked rows to
  `{ deployBackend, runMigrate, frontends }` (the pure mapping, split from the
  clack call as the existing `buildSourceRefOptions` is).

Gate before hand-back: `npm run lint`, `npm test`, `npm run typecheck`,
`npm run build`, `pre-commit run --all-files`.

## Consequences / follow-ups

- Update `src/build/frontends.ts` + `src/commands/build.ts` headers (the
  "deploy is infra-gated / without attempting S3/CloudFront deploy" notes are
  now stale).
- Update `docs/HANDOFF.md` "What is PENDING" item 1 (frontend deploy) and
  `docs/README.md` / `HOW-TO-USE.md` command tables to include frontend deploy.
- `docs/GAP-REGISTER.md`: if the docs-site provisioning or the `--ci` frontend
  path is left open, record it there with a corrective seed (repo rule).
- When docs-site infra lands: add `frontends.apps.docs` — no code change.

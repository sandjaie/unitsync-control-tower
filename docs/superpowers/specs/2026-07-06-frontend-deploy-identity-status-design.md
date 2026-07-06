# Frontend Deploy Identity + Status

Date: 2026-07-06
Status: Approved

Adds two linked capabilities to `uct`:

1. **Deploy identity for frontends** — every frontend deploy stamps the exact
   version/branch/commit it shipped onto the deployed artifact, in the *same*
   `<version>+<slug>.<sha>` convention the CAC / Platform Admin apps now render
   in their own footers (UnitSync PR #963, merged). This is the frontend
   equivalent of the backend's task-def revision: a durable answer to "which
   build is live?"
2. **Frontend status** — `uct status` (one-shot, `--json`, and the live
   Dashboard) grows a **FRONTENDS** section showing, per provisioned app, the
   deployed identity, when `index.html` last changed, and the CloudFront
   distribution's propagation state.

## Problem

`uct status` today reports the backend only — a panel titled "Staging backend"
(`src/commands/status.ts:108`) covering SERVICE / TASKS / HEALTH (ECS service,
task-def revision, RDS, ALB probes). After a frontend deploy the operator's
only confirmation is the deploy run's own output (`110 up · 97 stale ·
invalidated /index.html`); there is no standing "what frontend is live" view.

For the backend, the ECS **task-def revision**
(`us-stg-...-backend-api-reg-01:1`) is a natural version pointer AWS tracks.
A static S3 + CloudFront frontend has no built-in equivalent — S3 just holds
files. So "which version is live" must come from something *we* attach at
deploy time.

The version identity already exists — UnitSync PR #963 (merged) makes the CAC
and Platform Admin apps self-compute `<surface>@<version>+<slug>.<sha>` (e.g.
`platform@0.15.0+develop.f28e0a7`) at build time and render it in their
footers. But that identity is not recorded anywhere `uct status` can read it
back. This design records it (S3 object metadata on `index.html`) and surfaces
it.

## Goals

- Every frontend deploy of a provisioned Vite app stamps
  `x-amz-meta-uct-version: <version>+<slug>.<sha>` onto its `index.html`,
  **byte-for-byte identical** to the identity the app bakes into its own
  footer.
- `uct status`, `uct status --json`, and the live Dashboard each render a
  **FRONTENDS** section: per app, the deployed identity, `index.html`
  last-modified time, and CloudFront `Status` (`Deployed`/`InProgress`) +
  `Enabled`.
- Reuse UnitSync #963's format logic as the **single source of truth** — never
  reimplement `slugify`/`versionFrom` in control-tower.
- Best-effort throughout: an app deployed before this ships, an unreachable
  read, or a pre-#963 worktree degrades to `unknown` / an inline notice, never
  a crash or a broken panel.

## Non-goals

- **No env picker / app picker.** There is one env (staging; prod is not stood
  up — `resolveEnv` throws for it) and two provisioned apps. A picker is
  friction, not a feature — add one when prod lands and it should apply to the
  whole tool, not just status.
- **`docs` site is out of scope.** It is Docusaurus (not Vite — no `#963`
  integration, no `vite.config` define) and is intentionally unprovisioned
  (`environments.ts:165`). The FRONTENDS section shows only provisioned Vite
  apps (`cac`, `platform`).
- **No new IAM for operators.** Status runs under the env's admin profile
  (`unitsync-staging-admin`), which already exercises `GetDistribution` +
  `HeadBucket` in the frontend-deploy preflight. Scoped CI-role read perms are
  a future UCT-7 concern, recorded as a gap, not gating this work.

## Background: UnitSync PR #963 (the identity contract)

The merged app-repo PR defines the canonical identity and — critically for us
— computes it **env-first, git-fallback**:

- `scripts/deployment-identity.mjs` exports pure `slugify(ref)` and
  `versionFrom(tag)` plus `deploymentIdentity(surface, cwd)`.
- `versionFrom`: strip a leading `v` only before a digit; drop any SemVer
  `+build.x` suffix; fall back to `dev` (never `v0.0.0`) when no tag.
  (`versionFrom('v1.4.0') → '1.4.0'`, `versionFrom('v1.4.0+build.5') →
  '1.4.0'`, `versionFrom('') → 'dev'`, `versionFrom('version-2') →
  'version-2'`.)
- `slugify`: lowercase; `/ _ . space → -`; strip other specials; collapse `-`;
  trim leading/trailing `-`; hard-cap 32 chars; fall back to `unknown`.
  (`slugify('develop') → 'develop'`, `slugify('release/1.4.0') →
  'release-1-4-0'`, `slugify('') → 'unknown'`.)
- `deploymentIdentity(surface, cwd)` reads `UNITSYNC_VERSION` /
  `UNITSYNC_SOURCE_REF` / `UNITSYNC_COMMIT_SHA` from the environment, each
  falling back to `git ... ` at `cwd` when its var is empty. Its
  `deploymentId` is `` `${surface}@${version}+${sourceSlug}.${shortSha}` ``.
  Locked by a test: env `{v:'v1.4.0', ref:'feature/billing-rbac',
  sha:'abc1234def5678'}` → `platform@1.4.0+feature-billing-rbac.abc1234`.
- Each app's `vite.config.js` `import { deploymentIdentity }` from that script
  and calls it **at config-load (build) time**, inlining
  `VITE_DEPLOYMENT_ID/VERSION/SLUG/SHA` via `define`. So env vars set at
  `npm run build` time reach the footer.

The `.mjs` is a **leaf module** — it imports only `node:child_process`, has no
top-level mutable state, and the app root `package.json` is `{}` (no `exports`
map). It is therefore safe to dynamically `import()` its pure exports from a
materialized worktree.

## Why control-tower must feed the identity, not let the app git-derive it

`uct` materializes a build worktree with `git worktree add --detach <sha>`
(`source-ref.ts:364`). In a **detached HEAD** worktree, `git rev-parse
--abbrev-ref HEAD` returns literally `HEAD`, which #963 maps to branch
`detached` → slug `detached`. So if control-tower did **not** set
`UNITSYNC_SOURCE_REF`, every non-`local` footer would read `detached` instead
of the operator's chosen ref.

Therefore control-tower **must** set the identity env vars for the build, and
`uct` already holds exactly what's needed in the resolved `SourceRef`.

## Architecture

One derivation feeds both the app build (footer) and the S3 stamp; #963's
format functions are the only formatter.

```
DEPLOY (deploy-frontend.ts, per provisioned Vite app, serial loop)
  ┌ root = materializeSourceRef(sourceRef)          [detached worktree]
  │ env  = sourceRefToBuildEnv(sourceRef, root)     [pure, returns ALL 3 vars]
  │        ├ UNITSYNC_SOURCE_REF = bare ref name (never the label)
  │        ├ UNITSYNC_COMMIT_SHA = sourceRef.sha (or git in --repo, or '')
  │        └ UNITSYNC_VERSION    = versionFrom-safe: release→tag, else
  │                                git describe in `root` (try/catch → 'dev')
  ├─→ buildFrontendApp(root, app, env)              [vite bakes the footer]
  └─→ stamp = frontendStampBody(env, root)          [imports #963's slugify+
  │          = `${versionFrom(env.UNITSYNC_VERSION)}`               versionFrom
  │            + '+' + `${slugify(env.UNITSYNC_SOURCE_REF)}`        from the
  │            + '.' + `${env.UNITSYNC_COMMIT_SHA.slice(0,7)}`      worktree]
  └─→ syncDir(..., { indexMetadata: { 'uct-version': stamp } })
             [attaches Metadata to the index.html PutObject ONLY]

STATUS (status.ts + Dashboard, per provisioned app)
  ├ HeadObject index.html on the BUCKET (clients.s3)
  │   → Metadata['uct-version'] (lowercased, unprefixed) + LastModified
  └ GetDistribution (clients.cloudfront)
      → Distribution.Status + Distribution.DistributionConfig.Enabled
  render FRONTENDS in showStatus + --json + Dashboard
```

**Why stamp == footer (the load-bearing invariant):** both the vite build and
the stamp derive from the *same three env values* `uct` computes once. The
build passes them to #963's `deploymentIdentity` (env-first, so it uses our
values). The stamp calls #963's *own* `slugify`/`versionFrom` on the same
values. Same functions, same inputs → identical output, independent of each
process's working directory. `UNITSYNC_VERSION` is pinned to a
`versionFrom`-safe value (`release→tag`, else the `git describe` result, else
`dev`) so neither side ever falls through to an ambiguous-cwd `git describe`.

## Components

### New

**`src/build/deployment-env.ts`** — pure `sourceRefToBuildEnv(ref,
worktreeRoot)` returning `{ UNITSYNC_SOURCE_REF, UNITSYNC_COMMIT_SHA,
UNITSYNC_VERSION }` for every `SourceRef` kind (always all three — never a
partial set, which would let #963 git-fill the missing field at an ambiguous
cwd). Mapping:

| kind | `UNITSYNC_SOURCE_REF` | `UNITSYNC_COMMIT_SHA` | `UNITSYNC_VERSION` |
|---|---|---|---|
| `develop` | `develop` | `ref.sha` | `git describe` in root, else `''` |
| `branch` | `ref.name` | `ref.sha` | `git describe` in root, else `''` |
| `custom` | `ref.value` | `ref.sha` | `git describe` in root, else `''` |
| `release` | `ref.tag` | `ref.sha` | `ref.tag` |
| `local` | `git rev-parse --abbrev-ref HEAD` in `ref.path`, else `local` | `git rev-parse HEAD` in `ref.path`, else `''` | `git describe` in `ref.path`, else `''` |

`git describe --tags --abbrev=0` is wrapped in try/catch returning `''` (no
tags / not a repo), exactly like #963's `git()` wrapper — a fresh untagged
repo must not crash the deploy. Empty `UNITSYNC_VERSION` is fine (#963
`versionFrom('') → 'dev'`).

**`src/build/frontend-identity.ts`** — `frontendStampBody(env, worktreeRoot):
Promise<string>` dynamically imports `{ slugify, versionFrom }` from
`<worktreeRoot>/scripts/deployment-identity.mjs` and returns
`` `${versionFrom(env.UNITSYNC_VERSION)}+${slugify(env.UNITSYNC_SOURCE_REF)}.${env.UNITSYNC_COMMIT_SHA.slice(0,7)}` ``.
Wrapped in try/catch: a pre-#963 worktree (no such script) or any import
failure returns `null`, and the deploy proceeds without a stamp (status shows
`unknown`). Never reimplement the format rules — import them.

### Modified

- **`src/aws/s3.ts`** — `syncDir` gains an optional
  `opts: { indexMetadata?: Record<string,string> }`; when the per-file key is
  exactly `index.html`, attach `Metadata: indexMetadata` to that
  `PutObjectCommand` only. Add `headObject(clients, bucket, key):
  Promise<{ metadata: Record<string,string>; lastModified: Date | undefined }>`
  (new `HeadObjectCommand` import) reading `response.Metadata` (keys come back
  lowercased, unprefixed) and `response.LastModified`.
- **`src/aws/cloudfront.ts`** — `distributionStatus(clients, id):
  Promise<{ status: string | undefined; enabled: boolean | undefined }>`
  reading `out.Distribution?.Status` and
  `out.Distribution?.DistributionConfig?.Enabled` (NOT `Distribution.Enabled`
  — that field does not exist in the SDK type). Reuses the `GetDistribution`
  call `assertDistribution` already makes.
- **`src/build/frontends.ts`** — `buildFrontendApp(root, app, extraEnv?)` gains
  a third param; calls `buildEnvFor(app.viteEnv, { ...process.env,
  ...extraEnv })`. `buildEnvFor` strips only `VITE_*`, so the non-prefixed
  `UNITSYNC_*` pass through. `process.env` is never mutated.
- **`src/commands/deploy-frontend.ts`** — after `materializeSourceRef`, build
  `env = sourceRefToBuildEnv(sourceRef, root)`, pass it to
  `buildFrontendApp(root, app, env)`, compute `stamp =
  frontendStampBody(env, root)`, pass `{ indexMetadata: stamp ? { 'uct-version':
  stamp } : undefined }` to `syncDir`. The loop is already serial (`for..of`),
  so no cross-app env bleed.
- **`src/commands/status.ts`** — extend `StatusSnapshot` with `frontends`;
  add a best-effort `frontendStatuses(clients, env)` fetcher (gated on
  `env.frontends.deployEnabled` and the provisioned-app set) to
  `fetchStatusSnapshot`'s `Promise.all`; render a FRONTENDS section in
  `showStatus`; **add `frontends` to the hand-enumerated `--json` object AND
  the `showStatus` destructure** (both list fields explicitly — omission is a
  silent drop). Per-app failure is captured in the row, not thrown (copy the
  `liveImageTag` best-effort pattern).
- **`src/ui/dashboard/Dashboard.tsx`** — add a FRONTENDS `<Box>` section
  mirroring the HEALTH block, reading `snap.frontends`.
- **`src/ui/dashboard/snapshot-diff.ts`** — the diff is field-selective, so
  adding `frontends` does not break it; add a `frontends` comparison block so
  identity changes flash/log like backend fields (and update the
  `ChangedFields` doc comment). Border-tone (`panelTone`) unchanged unless
  frontend health should drive it — it should not (frontend is informational).

## Data shape

```ts
interface FrontendStatus {
  readonly key: FrontendAppKey;          // 'cac' | 'platform'
  readonly version: string | null;       // '0.15.0+develop.f28e0a7', or null → 'unknown'
  readonly lastModified: string | null;  // ISO, from index.html LastModified
  readonly cloudfront: { readonly status: string | undefined; readonly enabled: boolean | undefined };
  readonly error?: string;               // set when a read failed; row shows it inline
}
// StatusSnapshot gains:  readonly frontends: FrontendStatus[];
```

Rendered:

```
FRONTENDS
  cac       0.15.0+develop.f28e0a7   2h ago   CF Deployed
  platform  0.15.0+develop.f28e0a7   5h ago   CF InProgress
```

`--json` gains a `frontends: FrontendStatus[]` array with the same fields.

## Error handling / edge cases

- **Unstamped app** (deployed before this ships, or stamp import failed):
  `HeadObject` has no `uct-version` meta → `version: null` → row shows
  `unknown` (redeploy to populate). Not an error.
- **`local` non-git path** → `UNITSYNC_SOURCE_REF='local'`, sha `''` → stamp
  degrades to a `local`-ish/`dev` identity; a real local git checkout derives
  a correct one.
- **`git describe` with no tags** → try/catch → `''` → `versionFrom` → `dev`.
  Never crashes the deploy.
- **Pre-#963 worktree** (no `scripts/deployment-identity.mjs`) →
  `frontendStampBody` returns `null` → deploy proceeds unstamped.
- **HeadObject / GetDistribution fails** (transient, perms) → that row's
  `error` is set and shown inline (`cac ⚠ unreachable`); the panel and the
  backend sections still render.
- **CloudFront caching is irrelevant** — status `HeadObject`s the **bucket**
  directly via `clients.s3`, not the CloudFront-fronted URL (CloudFront does
  not forward `x-amz-meta-*` to viewers). Any implementation reading through
  the distribution URL would be wrong.
- **Metadata is per-object-version and cleared by a later metadata-less
  PutObject** — `syncDir` re-uploads `index.html` with the conditional
  metadata every deploy, so it self-refreshes. If a deploy is interrupted
  before `index.html` uploads, the stamp is stale/absent → `unknown` (an
  operator might misread as a failed deploy; acceptable).

## Testing

- **`deployment-env.ts`**: `sourceRefToBuildEnv` returns the full triple per
  kind (table above); a detached-worktree case asserts `UNITSYNC_SOURCE_REF`
  is the ref name, not `detached`; untagged → `UNITSYNC_VERSION=''`.
- **`frontend-identity.ts`**: `frontendStampBody` against a fixture worktree
  containing a copy of #963's `.mjs` → asserts the composed body equals the
  `deploymentId` body for #963's own test vectors (e.g.
  `1.4.0+feature-billing-rbac.abc1234`); missing `.mjs` → `null`.
- **`s3.ts`**: `syncDir` attaches metadata to `index.html` only, not other
  keys; `headObject` parses `Metadata` + `LastModified`.
- **`cloudfront.ts`**: `distributionStatus` maps `Status` +
  `DistributionConfig.Enabled` from a stubbed `GetDistribution` response.
- **`status.ts`**: snapshot includes `frontends`; gated off when
  `deployEnabled=false`; unstamped → `unknown`; a read failure sets `error`
  and does not throw; `--json` includes `frontends`.
- **Dashboard**: FRONTENDS renders from a snapshot; a stubbed diff flashes on
  identity change.

## Rollout / PR sizing

Two PRs at the 300-400 LOC budget, split at the natural deploy/status seam:

- **PR A — Deploy identity:** `deployment-env.ts`, `frontend-identity.ts`,
  `s3.ts` (`indexMetadata`), `frontends.ts` (`extraEnv`), `deploy-frontend.ts`
  wiring + tests. Ships the stamp + the app-footer env fix.
- **PR B — Frontend status:** `s3.ts` (`headObject`), `cloudfront.ts`
  (`distributionStatus`), `status.ts` snapshot + render + `--json`,
  `Dashboard.tsx`, `snapshot-diff.ts` + tests. Ships the FRONTENDS section.

PR B depends on PR A only for real data (an unstamped app just shows
`unknown`), so they can land in order without a hard code dependency.

## Known gaps / accepted risk

- **CI read perms (UCT-7 follow-up):** the future OIDC CI wrapper runs under a
  scoped app-deploy role documented as write-only (`s3:PutObject/DeleteObject`
  + `cloudfront:CreateInvalidation`). Running `uct status` there would need
  `s3:GetObject` + `cloudfront:GetDistribution` added. Record on the
  CI-credential-seam work — not a gate here (operators use the admin profile).
- **Cross-repo format coupling:** the stamp reuses #963's `slugify`/
  `versionFrom` by importing them from the worktree, so the format cannot
  drift. If #963's script is ever renamed or its exports change, the stamp
  degrades to `unknown` (caught, non-fatal) rather than drifting silently.
- **`docs` site** remains without a deploy-identity story (Docusaurus, no
  #963). If it is ever provisioned, its identity mechanism is a separate
  design.

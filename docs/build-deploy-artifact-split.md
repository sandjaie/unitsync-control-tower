# Build/Deploy Artifact Split — design evaluation & plan

Status: **implemented** (2026-07-12). Author: planner. Design locked 2026-07-08.

**Current truth (supersedes “pending” wording below):** frontend deploy is
artifact-only. `deployFrontendFromArtifact` is the sole product path (web Deploy,
interactive shell, frontend rollback). The legacy source-built `deployFrontends`
rebuild-at-deploy path was deleted 2026-07-12. Command-mode/`--ci` still does not
select frontends (`frontends: []`); see open gap UCT-18 in `GAP-REGISTER.md`.
Historical sections below retain the original design narrative and may still say
“pending” or describe coexistence with rebuild-at-deploy — treat those as
archived planning context, not live behavior.

Companion to [`deploy-sequence.md`](./deploy-sequence.md) (the backend mutation path — nothing here regresses it) and [`environments.ts`](../backend/src/config/environments.ts) (the resource registry this touches).

## Decision log (locked 2026-07-08)

Confirmed with the operator; these override any earlier framing below.

1. **Per-env artifacts (§4 option a).** `VITE_*` is baked at build time, so one tar cannot serve two envs. Runtime `/config.json` (option b) stays the future north star but is not blocked on here.
2. **Build asks version *and* env, one env per run.** Not "build all envs at once". Build reuses the existing source-ref picker for the version, then adds one env picker (mirrors how `deploy` already asks for env), bakes that env's `VITE_*`, and produces exactly one `…-<env>.tar.gz`. Rationale: reuses the existing interaction, is honest about producing one artifact per (app, version, env), and never builds a prod artifact you won't deploy.
3. **`docs` excluded** from the artifact system for now. It is not provisioned in staging and outputs `docs-site/build/` (not `dist/`); excluding it also avoids a per-env-vs-single / `dist`-vs-`build` branch. Add it when it actually needs artifact rollback.
4. **Full lifecycle is in scope** — build → deploy-from-artifact → rollback → promote. This is designed as one coherent system, then shipped in independently-verifiable steps (§8); scope is not trimmed to fewer features.
5. **Bucket + shared account live in a shared module constant** (`SHARED_ACCOUNT`, `ARTIFACTS_BUCKET`), not per-`EnvConfig` — the bucket is account-level, one per account, exactly like `registryAccountId`. Today `494506752611` is only inline literals; this introduces the first named shared-account constant.

**Verified code facts (2026-07-08), correcting a few path references below:** `buildFrontendApp` is in `src/build/frontends.ts` (not `build.ts`); `deployFrontends` is in `src/commands/deploy-frontend.ts`; `syncDir` in `src/aws/s3.ts` reads each file into a Buffer (no streaming/multipart today); `tagPrefix` is a **private** fn in `src/build/docker.ts` (must be exported or lifted); prompts use `@clack/prompts`; the deploy picker reuses the `PickerRow`/`runListPicker` machinery in `src/ui/list-picker/`; tests are `node:test` under `tests/*.test.ts`, `npm run verify` = lint + test + typecheck + test:typecheck + build + verify:install. The S3 index stamp is a single `uct-version` metadata key (carrying `version+slug.sha`), not three separate keys.

## PR set 2 addendum (locked 2026-07-09, brainstormed against the MERGED unified-ink-shell)

PR set 1 (the ink nav shell) is merged. Re-mapping the artifact work onto the merged code surfaced a divergence the original §1–§9 framing missed, plus two operator decisions:

6. **CRITICAL — the *build* path does not bake per-env `VITE_*` today; only the *deploy* path does.** There are two frontend builders: `buildFrontendApp` (used by `deployFrontends`) bakes `app.viteEnv` via `buildEnvFor`; `buildFrontendTargets` (used by `buildTargetsForSelection`, the *build* command) uses a hardcoded `TARGETS` table with **no `viteEnv`**. A correct per-env artifact requires the build to bake the chosen env's config. **DECISION: route the frontend build producer through `buildFrontendApp`** (the proven, viteEnv-baking builder) — needs the env chosen first, so `frontendApp(env, key)` resolves. `buildFrontendTargets` has exactly ONE caller (`build.ts:162`); after this reroute it and its `TARGETS` table become dead code and are **deleted** — leaving ONE env-aware frontend builder for both build and deploy (the partial-unification benefit for free, without refactoring the deploy path).

7. **The Build flow gains an env picker: `Source → Env → Apps`.** Today the shell's Build branch goes `sourceRef → buildTargets` with NO env screen (Deploy has one). **DECISION: insert the existing `EnvScreen` into the Build flow after source-ref** (mirrors Deploy's ordering), thread the chosen `EnvKey` into `runBuild → buildTargetsForSelection → buildFrontendApp` so the right `viteEnv` is baked. `EnvScreen`/`envRows` already exist; also fix `onEnvPick` (`Shell.tsx:280`) which currently DISCARDS the chosen key — it must store it.

8. **Bucket is CREATED** (infra, 2026-07-09): `us-shared-ap-south-1-s3-artifacts-reg-01` in `494506752611`, ARN `arn:aws:s3:::us-shared-ap-south-1-s3-artifacts-reg-01`, frontend prefix `arn:…/frontend/*`. No longer a blocker; build against it now, stub S3 in tests (repo pattern).

9. **Net-new confirmed:** no `GetObjectCommand` anywhere (consumer download is new), no `tar` shell-out, no `src/config/shared.ts`, no `SHARED_ACCOUNT`/`ARTIFACTS_BUCKET`, no artifact field on the audit record. All uploads are buffer-based (`PutObject` with a `readFile` Buffer) — a tar upload is one `PutObject` of the tar's Buffer. Reuse `taggableRefOf(sourceRef)` + a newly-exported `tagPrefix` for the key stem `tagPrefix(ref)-<sha7>` (NOT `deployTag`, whose `uniqueTagSuffix` breaks greppability).

10. **Cross-account access = ZERO uct code (traced 2026-07-09).** The artifacts bucket is in the shared account `494506752611`; `uct` runs under the staging profile (`928747699841`). The existing single S3 client (`clients.ts:71`, staging creds) reaches it **by name**, gated only by the bucket's resource policy — the exact analog of how ECR push works today (staging creds → shared registry, gated by the repo resource policy; NO AssumeRole). `assertAccount` (`clients.ts:128`) checks the *caller* is staging, never the *target* account, so it does not interfere. **Infra action (unitsync-aws-infra repo, delivered to operator):** add a bucket resource policy granting the staging principal (the same ARN the shared ECR repo policy grants `ecr:PutImage`) `s3:PutObject` on `…/frontend/*` (build writes), `s3:GetObject` on `…/frontend/*` (deploy reads), and `s3:ListBucket` on the bucket with a `frontend/*` prefix condition (picker lists). No identity-side change if the staging profile is admin. The producer/consumer just point the existing S3 client at `ARTIFACTS_BUCKET`.

**Consumer (§2a) implementation specifics:**
- **Picker metadata read (DECISION):** `listArtifacts` does `ListObjectsV2` under `frontend/<app>/` filtered to the `-<env>` suffix (keys + `LastModified`), sorts newest-first, caps to last N, then `HeadObject`s **only those N** to read `uct-version`/`uct-built-at`/`uct-source-ref` for legible rows (`platform · v1.4.0 (abc123f) · built 2h ago`). Key stem gives identity; HeadObject gives authoritative provenance. N small → few round-trips.
- **The `uct-version` stamp MOVES to the artifact.** Today the consumer computes `frontendStampBody` at deploy time (it has the source). With the artifact path the consumer no longer builds — so the **producer** stamps `uct-version` (+ source-ref/commit-sha/built-at/built-by) as object metadata at build time (Section A), and the consumer reads it back from the artifact and passes it to `syncDir`'s `indexMetadata`. The artifact carries its own identity; `frontendStampBody`/`materializeSourceRef` leave the deploy path entirely.
- **Consumer replaces ONLY `deploy-frontend.ts:90-106`** (the produce-`outDir` block: `materializeSourceRef` + `buildFrontendApp` + `frontendStampBody`); everything from `:108` (sync → invalidate → audit) is byte-for-byte unchanged. New: `deployFrontendFromArtifact(clients, env, {app, artifactKey, stamp})` and `src/aws/artifacts.ts` (`listArtifacts`, `downloadAndUnpack` via `GetObject` + `tar -xzf`).

---

## 1. Verdict

**Adopt the split for frontends. Do not "adopt" it for the backend — the backend already is the split; only its wiring needs a small change. Defer cross-account IAM role assumption entirely to Phase E.**

The proposal is three separable ideas wearing one hat:

| Idea | Backend/Flyway today | Frontend today | Verdict |
|------|----------------------|----------------|---------|
| Immutable artifact in shared account, addressed by digest/tag | **Already done.** `buildAndPush` pushes to shared ECR (`494506752611`) and captures the immutable digest from buildx `--metadata-file`; deploy consumes that exact digest. | **Not done.** `deployFrontends` rebuilds from a materialized worktree at deploy time and `aws s3 sync`s the fresh `dist/`. No archived artifact exists. | **Frontend artifact bucket is the one genuinely new, genuinely worthwhile piece.** |
| `build` and `deploy` as strictly separate commands (deploy sources versions from the registry, not git) | **Partial.** `build` and `deploy` are separate *functions*, but `index.ts` calls `buildTargetsForSelection(...)` then `deployBackend(...)` in **one flow**, passing the digest in-process. Deploy never re-discovers a version from ECR — it deploys what this run just built. | Same — build-at-deploy, one flow. | **A real change: deploy must be able to run standalone against a pre-existing artifact chosen from a registry/bucket listing.** Worth it once artifacts are durable; see the env-baking crux (§4) before believing a single frontend artifact can be "picked" for any env. |
| `deploy` assumes a per-env IAM role to reach env accounts | **Not done.** Everything runs as one profile-pinned identity (`fromIni(env.profile)`); cross-account ECR works via **repo resource policy**, not `sts:AssumeRole`. There is zero AssumeRole machinery in the codebase. | Same. | **Defer to Phase E.** Staging is reachable today with its own admin profile; the multi-account-via-assume-role model only matters when prod is a distinct account. Building it now is speculative. |

For a solo/small-team operation with staging live and prod pending, the honest scoring:

- **Frontend artifact bucket + artifact-sourced deploy: yes.** It buys real rollback (§5), promote-to-prod integrity (§4), and removes "local machine state matters" for frontends. Cost is modest (one bucket, zip/unzip, a version picker).
- **Backend "conversion": no-op.** The backend is already digest-immutable in shared ECR. The only backend-relevant change is optionally letting `deploy` pick an **already-pushed** backend image tag from ECR instead of only deploying what the current run built. Low value today (solo operator almost always builds-then-deploys in one sitting), but it's the natural symmetry once the frontend picker exists. Ship it last, or not at all until a real need appears.
- **Role assumption: no, not now.** Blocked on Phase E and on the infra repo standing up cross-account roles. Do not scaffold it.

The one thing the proposal gets slightly wrong for uct: it frames this as replacing the deploy flow. It is not. The backend deploy sequence in `deploy.ts` (§6) is the crown jewel and stays byte-for-byte. This work adds an **artifact producer** (`build` writes a frontend `tar.gz` to S3) and an **artifact consumer** (a new frontend deploy path that pulls a `tar.gz` instead of rebuilding), leaving the backend path and every safety rail untouched.

---

## 2. Current state vs proposed

### Current (verified 2026-07-08)

- **Backend/Flyway:** `build.ts::buildBackendImages` → `docker.ts::buildAndPush` builds `linux/amd64`, pushes to shared ECR under a parseable tag (`develop-<sha7>-<unique>` etc., see `deployTag`), and captures the immutable digest. `deploy.ts::deployBackend` takes that `…@sha256:…` digest ref and runs the full gated sequence. Immutable, shared-account, digest-addressed — the proposal's backend half already exists.
- **Frontend:** `deploy-frontend.ts::deployFrontends` per app: gate → preflight (`assertAccount` + `headBucket` + `assertDistribution`) → **build now** (`buildFrontendApp` from a materialized worktree, `VITE_*` baked via `deployment-env.ts` + `frontends.ts::buildEnvFor`) → `s3.ts::syncDir` (immutable `assets/`, no-cache `index.html`, stale delete) → CloudFront `/index.html` invalidation. No archived artifact.
- **Wiring:** `index.ts` runs build then deploy in one interactive flow. The source picker (`wizard.ts::pickSourceRef`) lists **git refs** (develop tip + last commits, last 5 semver tags, branches) — human-legible.
- **Identity:** `AWS account guard only` — `assertAccount` pins one profile per env. No role assumption. Cross-account ECR read passes `registryId: env.ecr.registryAccountId`; cross-account push relies on the shared repo's resource policy granting the staging role `ecr:PutImage`.

### Proposed (uct-specific shape)

- **`build` (git → shared account):** pick source ref (unchanged picker); **pick one target env** (new picker, mirrors `deploy`'s env selection); pick apps. Backend/Flyway: unchanged (already pushes to shared ECR). Frontends: build the `dist/` **with the chosen env's `VITE_*` baked in**, **tar+gzip it, upload to a shared Artifacts S3 bucket** keyed by app + ref + env (§3, §4). Result: one immutable frontend artifact per (app, ref, env), alongside the immutable backend image.
- **`deploy` (shared → env):** pick env; pick apps; **pick artifact version from a listing of shared ECR tags / S3 keys, not git**. Backend: deploy the chosen ECR image (existing sequence). Frontends: download the chosen tar from shared S3, unpack, `syncDir` to the env bucket, invalidate. DB migrate: run the chosen Flyway image (existing gate).
- **Identity (Phase E):** deploy assumes the env account's app-deploy role. **Out of scope until prod exists.**

### 2a. Deploy from artifact — the consumer (frontends)

The value of the split is that **deploy becomes build-free**. Today `deployFrontends` (`src/commands/deploy-frontend.ts:88-105`) does `materializeSourceRef` → `buildFrontendApp` to produce `outDir`, then feeds it to `syncDir`. The artifact path replaces **only the "produce `outDir`" step**; everything downstream (`syncDir`'s immutable-`assets/` + no-cache-`index.html` + stale-delete logic, CloudFront invalidation, audit) is byte-for-byte unchanged.

**Flow:**
```
1. pick env       →  staging                          (existing env selection)
2. pick app(s)    →  cac / platform                   (existing multiselect)
3. pick artifact  →  NEW list-picker for (app, env), newest-first:
       › platform · develop (abc123f) · built 2h ago
         platform · v1.4.0 (9f2b1c)  · built 1d ago
         platform · fix-onboarding (3e1a7d) · built 3d ago
4. per app: gate → preflight (assertAccount / headBucket / assertDistribution — UNCHANGED)
          → GetObject the tar → tar -xzf to temp dir → syncDir → invalidate   (NO build)
```

**Net-new pieces** (verified: none exist today — no `GetObject`, no `tar`, no artifact listing):

| Piece | Location | Notes |
|-------|----------|-------|
| `listArtifacts(clients, app, env)` | new `src/aws/artifacts.ts` | `ListObjectsV2` under `frontend/<app>/`, filter `-<env>` suffix, read per-object metadata, sort newest-first by `uct-built-at`, cap to last N. Returns picker rows. |
| download + unpack | same module | `GetObjectCommand` (net-new) → temp file → `tar -xzf` (spawn, `docker.ts::run` pattern) into a scratch dir → return dir as `outDir`. |
| `deployFrontendFromArtifact(clients, env, {app, artifactKey})` | `deploy-frontend.ts` | download+unpack → **reuse existing sync/invalidate/audit stages verbatim**. Preflight (account guard, headBucket, assertDistribution) runs unchanged. |
| artifact picker | reuse `PickerRow` + `runListPicker` (`src/ui/list-picker/`) | Same machinery `rollback` uses. `id`=key, `label`=`platform · develop (abc123f)`, `badges`=[`built 2h ago`, env], newest pre-selected. |

**Empty-picker behavior (decision, locked — strict separation):** `deploy` **never builds.** If no artifact exists for the chosen (app, env), deploy does **not** fall through to a build — instead **the UI offers to navigate to the `build` command**. The operator goes to `build` (which asks version + env, produces + uploads the artifact), then returns to `deploy` and picks it from the now-populated list.

```
pick env → pick app → (no artifact found)
  ⚠ No staging artifact for platform.
  › Go to Build          ← UI navigates to the build command (version + env → upload)
    Cancel
  → build runs, artifact lands in S3
  → back in Deploy: artifact now appears in the picker → deploy it
```

This is the strict-separation contract:
- **`deploy` consumes only.** It imports zero build machinery; `buildFrontendApp` and `materializeSourceRef` are **removed from the deploy path entirely** (§8 Step 6 deletes them, not demotes them). No `--rebuild` escape hatch — deploy has no build code to fall back to.
- **`build` produces only.** One job: version + env → artifact in S3.
- **The UI is the only layer that knows both** and hands off between them. Build-then-deploy stops being one in-process flow (today's `index.ts` wiring) and becomes two commands the operator moves between via the menu.

**Two guarantees this path must hold:**

1. **Discoverability parity.** Today's picker shows git refs the operator recognizes; the artifact picker must be just as legible. This is why the key stem reuses `tagPrefix`+`sha7` and objects carry `uct-source-ref`/`uct-version`/`uct-built-at` metadata — the picker shows `platform · v1.4.0 (abc123f) · built 2h ago`, never a bare hash. Load-bearing, not cosmetic (see §7).
2. **Behavior-identical cutover.** Verification: deploy to staging from an artifact, then diff the served `index.html` `uct-version` stamp + `assets/` listing against a rebuild-at-deploy of the same ref. They must match before the artifact path can become default.

---

## 3. Artifact layout & bucket

**Bucket:** one shared-account bucket, e.g. `us-shared-ap-south-1-s3-artifacts-reg-01` (match the infra naming convention already used for shared ECR repos: `us-shared-ap-south-1-…`). Lives in `494506752611`. Versioning **on** (defence against accidental overwrite; the key scheme is already write-once, so versioning is a backstop, not the addressing mechanism).

**Key scheme** (the discoverability contract — see §7):

```
s3://<artifacts-bucket>/frontend/<app>/<ref-slug>-<sha7>-<env>.tar.gz
```

- `<app>` ∈ `cac | platform` (**`docs` excluded** — decision log #3; the `FrontendAppKey` union still includes `docs`, but the artifact producer skips it).
- `<ref-slug>-<sha7>` mirrors `docker.ts::tagPrefix` + `gitSha.slice(0,7)` exactly, so a frontend artifact and its sibling backend image share a legible, greppable stem (`release-v1-4-0-abc123f`, `develop-abc123f`). **Reuse the existing `tagPrefix` slug logic; do not invent a second slug scheme.** `tagPrefix` is currently private in `docker.ts` — export it (or lift the slug helper to a shared module) rather than duplicate it.
- `-<env>` suffix is **always present** (per-env artifacts, decision log #1/#2). `staging` / `production`.
- `.tar.gz` over `.zip`: `tar`/`gzip` are POSIX-native on the operator's mac and in CI, stream without a temp file, and preserve the flat `dist/` tree cleanly. `ponytail:` no zip dependency — `tar -czf`/`tar -xzf` via `execFile`, same pattern as the existing `spawn('npm', …)` calls.

**Lifecycle policy (infra-owned):** expire `frontend/**` noncurrent versions after 30 days; expire current objects after N (say 90) days **except** keep the artifacts referenced by the last M deploys. Simplest lazy version: a flat 90-day expiry on the whole prefix. `ponytail:` a blanket 90-day expiry is fine for a solo op; only add "keep last M" retention if 90 days ever proves too short for a rollback target. The audit log already records which artifact each deploy used, so "what's still deployed" is recoverable without S3 tags.

**Metadata on each object:** stamp `uct-source-ref`, `uct-commit-sha`, `uct-version`, `uct-built-at`, `uct-built-by` as object metadata (the same identity `deployment-env.ts::sourceRefToBuildEnv` already computes). This makes the version picker legible without parsing keys and mirrors the `uct-version` stamp `syncDir` already writes to `index.html`.

---

## 4. The env-baking crux (must resolve before "deploy picks a version")

Per-env `VITE_*` is baked at build time (`environments.ts` → `frontends.viteEnv`, injected by `buildEnvFor`, which also *strips ambient `VITE_*`* so the config is the only source). Concretely, staging bakes `VITE_API_URL=https://api.stg.unitsync.one` and `VITE_BASE_DOMAIN=stg.unitsync.one`. Prod will bake different values. **A single frontend artifact therefore cannot serve both envs.** This directly contradicts the naive "build one immutable artifact, deploy it anywhere" story.

Three options:

**(a) Per-env artifacts — `…-<sha7>-staging.tar.gz`, `…-<sha7>-production.tar.gz`. RECOMMENDED.**
- `build` bakes the chosen env's `VITE_*` and produces one artifact per (app, ref, env). Still immutable, still built-once-each. **Build asks for one target env per run** (decision log #2) — it does not build all envs at once; run `build` again for a second env.
- Deploy for env X pulls the `-X` artifact — a pure `s3 cp` + `tar -xzf` + `syncDir`, **no rebuild, no npm, no git** on the deploy side. The proposal's "deploy knows nothing about npm/source" holds.
- **Promote-to-prod integrity:** you deploy to prod *the exact same source commit* verified on staging — the artifacts are separate objects but share the `<sha7>` stem, so "same code, prod config" is provable from the key. This is the honest promote story: identical bytes is impossible (config differs), identical *source* is guaranteed and legible.
- Cost: building for a second env is a second `build` run. Trivial (a `dist/` is a few MB; the build is the expensive part and per-env `VITE_*` genuinely requires a rebuild anyway — see (b)).

**(b) Runtime config — env-agnostic artifact, config fetched/injected at boot.**
- The artifact bakes nothing env-specific; the app reads `/config.json` (or a placeholder-substituted `index.html`) at runtime, and deploy writes the env's config into the target bucket.
- One artifact serves all envs → true "build once, deploy anywhere", true byte-identical promote.
- **Cost: it requires changes in the frontend repos** (`community-admin`, `platform-admin` must stop reading `import.meta.env.VITE_*` at build time and fetch config at runtime; the `#963` footer identity and `platform-admin`'s onboarding `HandoffStep` that reads `VITE_BASE_DOMAIN` all move to runtime). That's out of this repo's control and a non-trivial frontend refactor. **Correct long-term architecture, wrong thing to block this work on.**

**(c) Deploy-time rebuild — status quo.**
- Zero new infra, but there is no artifact to roll back to and no promote guarantee (a prod deploy re-resolves and rebuilds; if `develop` moved or an npm dep floated, prod ≠ what staging tested). This is exactly the fragility the proposal exists to remove. **Reject as the target; it is the baseline we're improving on.**

**Recommendation: (a) per-env artifacts now; keep (b) as the eventual north star** once the frontend repos adopt runtime config. (a) is fully implementable inside uct with no cross-repo dependency, preserves the exact `VITE_*` semantics already in `environments.ts`, and delivers artifact rollback and a legible promote story immediately. When (b) lands in the frontend repos, uct drops the `-<env>` suffix and the per-env build multiplier — a clean future simplification, not a rewrite.

---

## 5. Rollback — the concrete win

**Today (frontend):** rolling back means re-running `deployFrontends` against an *older git ref*, which **rebuilds from source** (npm install + vite build in a fresh worktree) before syncing. That is: minutes of build, a dependency on the source being fetchable and building cleanly at that old commit, and no guarantee the rebuilt bytes match what was originally shipped (floating deps, toolchain drift).

**With artifacts (option a):** rollback is `s3 cp <old-artifact>` → `tar -xzf` → `syncDir(env-bucket)` → invalidate. **No build, no npm, no git, no worktree.** Byte-for-byte the artifact that was previously live.

Quantified for a solo operator:
- **Wall-clock:** artifact rollback is ~S3 download (MBs, seconds) + sync + invalidate — call it **under a minute**. Rebuild rollback is **npm ci + vite build (often 1–4 min for these apps) + sync + invalidate**. Roughly a **3–5× speedup on the path that matters most under pressure** (you're rolling back because something is broken).
- **Correctness:** rebuild rollback can *fail to reproduce* the old artifact (or fail to build at all at an old commit); artifact rollback cannot — it re-ships known-good bytes. This is the stronger argument than speed.
- **UX:** a rollback picker over S3 artifact keys/metadata (last N deploys per app+env) mirrors the existing `rollbackPickerRows` list-picker pattern (`rollback.ts`) — same interaction, different source.

Backend rollback is unchanged and already artifact-based (roll ECS to a prior ACTIVE task-def revision, which points at a prior immutable digest — `rollback.ts`). No regression, no change needed.

### 5a. Rollback & promote — locked shape

**Frontend rollback implementation (almost free — reuses §2a):**
- **Picker source: all artifacts for (app, env)** (decision, locked). List every artifact in S3 for the app+env via `listArtifacts`, newest-first; any built artifact is a valid rollback target (not just previously-deployed ones — no audit-log join needed).
- **LIVE detection:** read the live `index.html`'s `uct-version` stamp (already available via `headObject`, `s3.ts:94`) and match it to each artifact's `uct-version` metadata. The matching row renders `LIVE` and is `selectable:false` — exactly how `rollbackPickerRows` locks the live ECS revision today (`rollback.ts:60-73`). No new state store.
- **Deploy:** rollback *is* `deployFrontendFromArtifact` (§2a) against the picked older artifact. Zero new deploy code — only a picker + a call.

**Promote (staging → production) — designed now, built in Phase E:**
- **Promise:** prod runs the exact same source commit verified on staging. Staging/prod tars are separate objects (config differs), but share the `<sha7>` stem, so "same code, prod config" is provable from the key:
  `…-abc123f-staging.tar.gz` (verified) → promote deploys `…-abc123f-production.tar.gz`.
- **Mechanism (strict separation holds):** given the live staging artifact, look for the `…-<sha7>-production` sibling. If it exists → deploy it (§2a, prod env). If it doesn't → **route to `build` pinned to that sha + env=production** (same UI hand-off as the empty-picker case), which bakes prod `VITE_*` and uploads the sibling; then deploy it. Promote never builds inside the deploy/promote command — it consumes the prod sibling, producing it via `build` when absent. Same commit, prod config, guaranteed.
- **Blocked on Phase E:** prod deploy is the first `sts:AssumeRole` in the codebase (cross-account), which needs the infra repo to stand up the prod account + roles. The key scheme and metadata support promote from day one; the command itself ships in Phase E (§8 Step 7). Not scaffolded before prod is real.

---

## 6. What must NOT regress (the backend sequence)

The proposal's backend/deploy wording maps onto **what `deploy.ts` already does** — it does not replace it. Preserve exactly, unchanged:

- `assertNoRolloutInFlight` single-actor guard (UCT-11) and the shared pre-deploy-live snapshot.
- Flyway migrate as a **hard gate** via a fresh task-def revision registered at the new digest (never `RunTask` image-override — see `deploy-sequence.md` "Why the migrate image is baked into a fresh revision").
- Digest-ref assertion (`DIGEST_REF` regex, M4), UCT-owned typed task-definition rendering and registration.
- Circuit-breaker roll, `circuit-breaker-rollback` / `post-roll-verify` / `rollout-timeout` arbitration, smoke with active revert to the **captured** `preDeployLive`, fail-closed verification, post-success prune.
- The `DeployFailedStage` closed union ↔ `deploy-sequence.md` failure table invariant.
- The audit trail (`audit.ts`), account guard, migration-safety preflight.

**Mapping the proposal's backend language onto uct:**
- "assume env role, run ephemeral ECS RunTask with the pre-built Flyway image" → this is `runFlywayMigrate` **today**, minus the role assumption (which is Phase E). The Flyway image is already pre-built in shared ECR.
- "assume env role, update ECS service to the selected image tag" → this is `deployBackend`'s register+roll **today**, minus role assumption, and using an immutable **digest** (not a mutable tag — the tool deliberately deleted the tag→digest re-lookup helper; do not reintroduce it).

The **only** backend-side change this proposal implies is optional: letting `deploy` select an **already-pushed** ECR image (by parsing existing `deployTag`s via `deployTagSha`/`imageTagsForDigest`) rather than only deploying what the current run built. That is a picker addition, not a sequence change. Lowest priority — build it only when the frontend picker makes the asymmetry annoying.

---

## 7. Trade-offs to be honest about

- **Extra moving parts:** a bucket, tar/untar, artifact hygiene. Mitigated by: no new dependency (native `tar`), infra-owned lifecycle policy, and reusing the existing slug/identity code. Real but small.
- **Discoverability regression risk:** today's picker shows **git refs the operator recognizes** (`develop (tip)`, `v1.4.0`, branch names — `wizard.ts::buildSourceRefOptions`). An S3/ECR version picker must stay just as legible. **This is why the key stem reuses `tagPrefix` + `sha7` and why objects carry `uct-source-ref`/`uct-version` metadata** — the picker shows `platform · v1.4.0 (abc123f) · built 2h ago · staging`, not a bare hash. Sort newest-first, cap to last N per app+env, mirror the `rollback.ts` picker. Getting this wrong turns a friendly tool into a hash-guessing exercise; the tag convention is load-bearing, not cosmetic.
- **Wall-clock for a solo operator on the *forward* path:** for a normal first deploy, "build → zip → upload → (later) download → unzip → sync" is *slower* end-to-end than today's "build → sync" because it adds a round-trip through S3. The win is **not** on first deploy — it's on **every subsequent deploy of the same artifact** (promote staging→prod, redeploy, rollback), which become build-free. For a solo op who builds and deploys once in one sitting, the artifact path costs ~seconds extra on that first go and saves minutes on rollback/promote. Net positive, but be honest: if you *only ever* build-and-immediately-deploy-once and never roll back, the split is pure overhead. The rollback and promote cases are what justify it.
- **Migration coexistence (bounded):** during Steps 2–4 the old rebuild-at-deploy path and the new artifact path both exist, but as *separate menu entries*, not a fallback chain — the strict-separation decision (§2a: deploy never builds) means they never blur into one path. Step 5 deletes the rebuild path outright (no `--rebuild` escape hatch), so the coexistence is explicitly time-boxed to the migration window.

---

## 8. Migration path (ordered; each step ships alone)

Each step is independently shippable and independently revertible. "Blocked on Phase E" = needs the prod account and/or cross-account roles.

Steps updated for the strict-separation decision (deploy never builds; §2a). Each step ships alone, is independently revertible, and ends with a **`npm run verify` gate** (lint + test + typecheck + test:typecheck + build + verify:install) plus a **staging behavior check**. Full lifecycle, not a trimmed slice.

**Step 0 — Config + infra. Doable now.**
- New `src/config/shared.ts`: `SHARED_ACCOUNT = '494506752611'`, `ARTIFACTS_BUCKET = 'us-shared-ap-south-1-s3-artifacts-reg-01'` (first named use of the shared account; today only inline literals). Infra provisions the bucket + IAM (§9).
- **Verify:** bucket reachable; `headBucket(clients, ARTIFACTS_BUCKET)` passes under the build profile.

**Step 1 — Artifact producer. Doable now.**
- `build` asks source ref (existing picker) **+ one target env** (new `p.select`, mirrors deploy). New `src/build/frontend-artifact.ts` (`packArtifact(outDir) → tar.gz` via `spawn('tar', …)`; `uploadArtifact(clients, key, metadata)` via `PutObject`). Wire into `buildTargetsForSelection`. Export `tagPrefix` from `docker.ts` (or lift the slug helper). `docs` skipped.
- **Verify:** `uct build` (platform, staging) → object at `frontend/platform/<slug>-<sha7>-staging.tar.gz` with correct metadata; existing build/deploy unchanged (upload is additive).

**Step 2 — Artifact consumer (new menu path; default flow untouched). Doable now (staging).**
- `src/aws/artifacts.ts`: `listArtifacts(clients, app, env)` (`ListObjectsV2` + metadata, newest-first, last N), download (`GetObject`, net-new) + `tar -xzf` to temp dir. `deployFrontendFromArtifact(clients, env, {app, artifactKey})` reuses `deploy-frontend.ts`'s sync/invalidate/audit verbatim. Artifact picker via `runListPicker`.
- **Verify:** deploy platform to staging from a Step-1 artifact; diff served `index.html` `uct-version` stamp + `assets/` listing vs a rebuild of the same ref — must match.

**Step 3 — Artifact-based frontend rollback. Doable now (staging).**
- Extend rollback to offer frontend: `listArtifacts` picker (all artifacts for app+env; LIVE row locked via `uct-version` match against live `index.html`) → `deployFrontendFromArtifact`. Mirrors `rollbackPickerRows` + `rollbackBackendInteractive`.
- **Verify:** deploy A, then B, roll back to A; A's bytes live (stamp matches A).

**Step 4 — UI hand-off + artifact path becomes primary. Doable now (staging).**
- Empty-picker (no artifact for app+env) → **"Go to Build" UI navigation** (§2a), not an inline build. Artifact deploy becomes the default frontend deploy path.
- **Verify:** plain `uct deploy` of a frontend uses the artifact path; the empty case navigates to build cleanly and returns to a populated picker.

**Step 5 — Delete the rebuild-at-deploy path. After Steps 1–4 proven on staging.**
- Remove `buildFrontendApp` + `materializeSourceRef` from `deployFrontends`; deploy imports **zero** build code (no `--rebuild` — there is nothing to fall back to). Add the `artifact?` field to `buildFrontendDeployAuditRecord`.
- **Verify:** full `npm run verify` green; a clean staging deploy + rollback cycle with no build code in the deploy path.

**Step 6 — (Optional) backend deploy-from-existing-ECR-image picker. Doable now (staging). Low priority.**
- Let `deploy` select an already-pushed backend/Flyway image from ECR (parse `deployTag`s via `deployTagSha`) instead of only the current run's build. Feeds the unchanged `deployBackend`.
- **Verify:** deploy a previously-built ECR image to staging without rebuilding; full `deploy.ts` sequence runs green.

**Step 7 — Cross-account role assumption + prod artifacts + `promote`. BLOCKED ON PHASE E.**
- Add the deploy-role config; in `clients.ts`, wrap `fromIni(shared-profile)` with `fromTemporaryCredentials`/`AssumeRoleCommand` to reach the prod account — first `sts:AssumeRole` in the codebase, designed against the real prod layout. Produce `-production` artifacts; add `promote` (deploy the `-production` sibling of the staging-verified sha, routing to `build` if the sibling is absent — §5a).
- **Blocked on:** prod account stood up, prod stack applied (`environments.ts` prod entry filled), cross-account roles created in infra. Do not scaffold before then.

---

## 9. Infra prerequisites

**Shared artifacts S3 bucket (infra repo, shared account `494506752611`):**
- Name: `us-shared-ap-south-1-s3-artifacts-reg-01` (match convention).
- Versioning on; block public access; SSE-S3 (or KMS if the infra baseline uses it).
- Lifecycle: expire `frontend/**` after 90 days (start blanket; refine to "keep last M deploys" only if needed).
- Add its name to `environments.ts` — either a shared constant (it's account-level, same for every env) or an `artifacts` block on `EnvConfig`. Prefer a **shared constant/module** since the bucket is one per account, not per env — mirrors how `registryAccountId` is shared.

**IAM — write (build) vs read (deploy):**
- **Build writes:** the identity running `uct build` (today the staging admin profile) needs `s3:PutObject` on `arn:…:<artifacts-bucket>/frontend/*`. Symmetric with today's cross-account ECR push (shared-repo resource policy grants the staging role `ecr:PutImage`). Add a **bucket resource policy** on the shared artifacts bucket granting the build principal `PutObject`, exactly as the ECR repos grant `PutImage`.
- **Deploy reads:** the identity running `uct deploy` needs `s3:GetObject` + `s3:ListBucket` (scoped to the prefix) on the artifacts bucket. Today that's the same staging profile; under Phase E it's the assumed env-account role.
- Principle: **build is the only writer, deploy is a reader.** The env-account deploy role must never have `PutObject` on artifacts — it consumes, never produces. Enforce via the bucket policy.

**Cross-account role model (Phase E only):**
- Prod stack (new account) creates an app-deploy role trusting the shared/CI principal for `sts:AssumeRole`, with S3-sync + CloudFront-invalidate + ECS/ECR-read perms on the prod resources.
- `uct` assumes it in `clients.ts` (first AssumeRole). The **artifacts bucket read** can be granted either to the assumed prod role or kept on the shared identity that stages the download before assuming — decide when the prod account layout is real. Out of scope now.

---

## 10. Open questions

1. **Per-env vs runtime config (§4):** RESOLVED (decision log #1) — per-env artifacts now; runtime `/config.json` is the north star, `-<env>` suffix treated as removable when the frontend repos adopt it.
2. **`docs` app:** RESOLVED (decision log #3) — excluded from the artifact system for now.
3. **Artifact retention vs audit:** the audit log records which artifact each deploy used. Is a blanket 90-day S3 expiry safe, or is there a compliance/rollback horizon longer than 90 days? Sets the lifecycle policy. (Still open — infra decision.)
4. **Backend picker (Step 6):** worth building at all for a solo op, or is "deploy what I just built" sufficient indefinitely? Defer until the asymmetry with the frontend picker is actually felt.
5. **Bucket placement in config:** RESOLVED (decision log #5) — shared module constant (`SHARED_ACCOUNT`, `ARTIFACTS_BUCKET`).
6. **Promote command:** RESOLVED (§5a) — designed now (key scheme + sibling lookup), built in Phase E; routes to `build` for a missing prod sibling (strict separation).

---

## 11. Navigation & UI — unified ink shell (prerequisite; ships before the artifact work)

**Requirement (operator, locked):** *one navigation scheme, everywhere.* Every screen obeys the same contract: `Esc` = back (never exit, except a root-quit confirm), `Enter` = advance/confirm, `↑↓` = move + scroll when content overflows a fixed window, and a persistent header (env · region · breadcrumb) + footer (key hints) on every screen.

**Implementation note (shipped):** `Esc` = back on every screen. `←` is an additional back alias on the *selection* screens (source-ref, env, deploy-plan, build-targets, confirm) — but deliberately **not** on the text-entry screen (where `←` is cursor movement), the root menu (`Esc` = quit-with-confirm there), or the quit-confirm modal (`y`/`n`). The footer advertises `Esc` (accurate on every screen); `←` is an unadvertised convenience alias, kept off the screens where it doesn't apply. Each screen owns its own `useInput` (no competing root handler), so the contract is enforced per-screen.

**Why this is a prerequisite, not a nice-to-have (verified 2026-07-08):** the interactive app is a hybrid stitched at the `for(;;)` menu loop (`index.ts:127-138`):
- **clack half** — `pickAction` / `pickSourceRef` / `pickDeployPlan` / `confirmDeploy` (`wizard.ts`). Strictly linear, **no in-flow back**; on `Esc`/`Ctrl-C`, `unwrap` (`wizard.ts:79-85`) calls **`process.exit(0)`** — it kills the process. This is the source of "no navigation" and "Esc exits the app".
- **ink half** — dashboard, list-picker, deploy-view. These **already implement the target scheme**: `useInput` with `Esc = back` (`Dashboard.tsx:137`, `ListPicker.tsx:31`, `DeployView.tsx:35`), fixed bordered windows, `[Esc] Back` help bar.

You cannot add "back" to clack — it is structurally linear. So "one scheme everywhere" *requires* rewriting the clack half as ink screens, unifying the whole session under **one ink `<App>` with a screen-stack and one root `useInput`**. This extends a pattern the ink views already embody; it does not invent one.

**The screen-stack model:**
```
One ink <App> owns a stack of screens. Root useInput:
  Esc / ←  →  pop (go back).  At the root menu, Esc = quit (with confirm).
  Enter    →  advance / confirm (push next screen).
  ↑ ↓      →  move within screen; overflow SCROLLS in a fixed window.
  every screen: header (env · region · breadcrumb) + footer (key hints).

Menu ─▶ SourceRef ─▶ Env ─▶ Apps ─▶ Confirm ─▶ Build/Deploy output
  ◀── Esc pops each. No screen calls process.exit except root-quit.
```
The clack prompts become ink screens; the existing ink views fold into the same stack. The artifact pickers (§2a), the artifact rollback picker (§5a), and the strict-separation **"Go to Build" hand-off** are just more screens on this stack — which is exactly why the shell ships first (they are born in the final nav model, never rewritten).

**The six operator findings and their fixes:**

| # | Finding | Root cause (verified) | Fix in the unified shell |
|---|---------|----------------------|--------------------------|
| 1 | No navigation / no "back" | clack is linear (`wizard.ts`) | Screen-stack; `Esc`/`←` pops everywhere; breadcrumb header. |
| 2 | Build output should be a fixed, scrollable window | docker/npm spawn with `stdio:'inherit'` (`docker.ts:87`, `frontends.ts:60`) → raw fds, prints over the ink panel; nothing captures it | New `<LogPane>`: capture via `stdio:'pipe'`, feed lines into a bordered, height-capped, `↑↓`/PgUp-PgDn scrollable box. Extends the deploy-view `activeDetail` box (`DeployView.tsx:62`) but fed the real byte stream. |
| 3 | "Built + pushed …" too terse | one clack `log` line; reporter only gets summary strings (`build.ts:120`) | Rich result screen: per-target digests + tags, **frontend artifact keys + sizes** (new), timing, "next: Deploy →". |
| 4 | Status shows frontend version "unknown" | **not a read bug** — `status.ts:101` reads `metadata['uct-version']`; current `index.html` was uploaded without that key (pre-#963 or unstamped), so `?? null → 'unknown'` (`status.ts:152`) | **Free win** — any artifact-path deploy stamps `uct-version` (§2a/§3); status already reads it. Also surface artifact version + built-at in the status frontend rows. |
| 5 | `Esc` exits the app | `unwrap` → `process.exit(0)` (`wizard.ts:83`) | Gone by construction — the shell never exits except root-quit; `unwrap` is deleted with clack. |
| 6 | Other improvements | — | Persistent header/footer every screen; `Ctrl-C` = "really quit?" at root; in-flow edit (Esc from Confirm back to change env/apps without restarting); one `ListPicker` for source-ref/env/artifact/rollback (source-ref is a clack `select` today); scrollable status/logs/output. |

**Scope note:** this is a real UI rewrite (the whole clack chain → ink), separable from and **sequenced before** the artifact work. It ships as its own PR set. After it lands, the artifact screens (§1–§5) are added into the shell. The `docs`-exclusion, strict-separation, and per-env decisions above all still hold — the shell only changes *how* the operator moves between them.

**PR sequencing (two doc's worth of work):**
1. **PR set 1 — unified ink shell.** menu/source/env/apps/confirm → ink screens; one `useInput` stack; `Esc` = back everywhere; `<LogPane>` for captured build output; fix status "unknown" (surface the stamp). No artifact behavior yet.
2. **PR set 2 — artifact split (§0–§7).** Built directly as screens in the new shell.

**Visual validation (2026-07-08):** the nav shell and the four artifact screens (deploy artifact picker, empty→Go-to-Build hand-off, rich build result, rollback picker) were mocked in the brainstorming visual companion and approved by the operator. Confirmed: screen-stack with persistent header (env·region·breadcrumb) + footer (key hints); `Esc`/`←` pops the stack (quit only at root menu); build output in a fixed scrollable LogPane; legible artifact rows (`platform · develop (abc123f) · built 2h ago · staging`), never bare hashes. These mockups are the UI contract for PR set 1's screens.

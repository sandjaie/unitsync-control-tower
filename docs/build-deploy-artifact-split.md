# Build/Deploy Artifact Split — design evaluation & plan

Status: proposal evaluation (design only, no code). Author: planner. Date: 2026-07-08.

Companion to [`deploy-sequence.md`](./deploy-sequence.md) (the backend mutation path — nothing here regresses it) and [`environments.ts`](../src/config/environments.ts) (the resource registry this touches).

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

The one thing the proposal gets slightly wrong for uct: it frames this as replacing the deploy flow. It is not. The backend deploy sequence in `deploy.ts` (§6) is the crown jewel and stays byte-for-byte. This work adds an **artifact producer** (`build` writes a frontend zip to S3) and an **artifact consumer** (a new frontend deploy path that pulls a zip instead of rebuilding), leaving the backend path and every safety rail untouched.

---

## 2. Current state vs proposed

### Current (verified 2026-07-08)

- **Backend/Flyway:** `build.ts::buildBackendImages` → `docker.ts::buildAndPush` builds `linux/amd64`, pushes to shared ECR under a parseable tag (`develop-<sha7>-<unique>` etc., see `deployTag`), and captures the immutable digest. `deploy.ts::deployBackend` takes that `…@sha256:…` digest ref and runs the full gated sequence. Immutable, shared-account, digest-addressed — the proposal's backend half already exists.
- **Frontend:** `deploy-frontend.ts::deployFrontends` per app: gate → preflight (`assertAccount` + `headBucket` + `assertDistribution`) → **build now** (`buildFrontendApp` from a materialized worktree, `VITE_*` baked via `deployment-env.ts` + `frontends.ts::buildEnvFor`) → `s3.ts::syncDir` (immutable `assets/`, no-cache `index.html`, stale delete) → CloudFront `/index.html` invalidation. No archived artifact.
- **Wiring:** `index.ts` runs build then deploy in one interactive flow. The source picker (`wizard.ts::pickSourceRef`) lists **git refs** (develop tip + last commits, last 5 semver tags, branches) — human-legible.
- **Identity:** `AWS account guard only` — `assertAccount` pins one profile per env. No role assumption. Cross-account ECR read passes `registryId: env.ecr.registryAccountId`; cross-account push relies on the shared repo's resource policy granting the staging role `ecr:PutImage`.

### Proposed (uct-specific shape)

- **`build` (git → shared account):** pick source ref (unchanged picker); pick apps. Backend/Flyway: unchanged (already pushes to shared ECR). Frontends: build the `dist/`, **tar+gzip it, upload to a shared Artifacts S3 bucket** keyed by app + ref + env (§3, §4). Result: an immutable frontend artifact alongside the immutable backend image.
- **`deploy` (shared → env):** pick env; pick apps; **pick artifact version from a listing of shared ECR tags / S3 keys, not git**. Backend: deploy the chosen ECR image (existing sequence). Frontends: download the chosen zip from shared S3, unzip, `syncDir` to the env bucket, invalidate. DB migrate: run the chosen Flyway image (existing gate).
- **Identity (Phase E):** deploy assumes the env account's app-deploy role. **Out of scope until prod exists.**

---

## 3. Artifact layout & bucket

**Bucket:** one shared-account bucket, e.g. `us-shared-ap-south-1-s3-artifacts-reg-01` (match the infra naming convention already used for shared ECR repos: `us-shared-ap-south-1-…`). Lives in `494506752611`. Versioning **on** (defence against accidental overwrite; the key scheme is already write-once, so versioning is a backstop, not the addressing mechanism).

**Key scheme** (the discoverability contract — see §7):

```
s3://<artifacts-bucket>/frontend/<app>/<ref-slug>-<sha7>[-<env>].tar.gz
```

- `<app>` ∈ `cac | platform | docs` (the `FrontendAppKey` union).
- `<ref-slug>-<sha7>` mirrors `docker.ts::tagPrefix` + `gitSha.slice(0,7)` exactly, so a frontend artifact and its sibling backend image share a legible, greppable stem (`release-v1-4-0-abc123f`, `develop-abc123f`). **Reuse the existing `deployTag`/`tagPrefix` slug logic; do not invent a second slug scheme.**
- `-<env>` suffix only if per-env artifacts are chosen (§4, the recommended option). `staging` / `production`.
- `.tar.gz` over `.zip`: `tar`/`gzip` are POSIX-native on the operator's mac and in CI, stream without a temp file, and preserve the flat `dist/` tree cleanly. `ponytail:` no zip dependency — `tar -czf`/`tar -xzf` via `execFile`, same pattern as the existing `spawn('npm', …)` calls.

**Lifecycle policy (infra-owned):** expire `frontend/**` noncurrent versions after 30 days; expire current objects after N (say 90) days **except** keep the artifacts referenced by the last M deploys. Simplest lazy version: a flat 90-day expiry on the whole prefix. `ponytail:` a blanket 90-day expiry is fine for a solo op; only add "keep last M" retention if 90 days ever proves too short for a rollback target. The audit log already records which artifact each deploy used, so "what's still deployed" is recoverable without S3 tags.

**Metadata on each object:** stamp `uct-source-ref`, `uct-commit-sha`, `uct-version`, `uct-built-at`, `uct-built-by` as object metadata (the same identity `deployment-env.ts::sourceRefToBuildEnv` already computes). This makes the version picker legible without parsing keys and mirrors the `uct-version` stamp `syncDir` already writes to `index.html`.

---

## 4. The env-baking crux (must resolve before "deploy picks a version")

Per-env `VITE_*` is baked at build time (`environments.ts` → `frontends.viteEnv`, injected by `buildEnvFor`, which also *strips ambient `VITE_*`* so the config is the only source). Concretely, staging bakes `VITE_API_URL=https://api.stg.unitsync.one` and `VITE_BASE_DOMAIN=stg.unitsync.one`. Prod will bake different values. **A single frontend artifact therefore cannot serve both envs.** This directly contradicts the naive "build one immutable artifact, deploy it anywhere" story.

Three options:

**(a) Per-env artifacts — `…-<sha7>-staging.tar.gz`, `…-<sha7>-production.tar.gz`. RECOMMENDED.**
- `build` bakes each env's `VITE_*` and produces one artifact per (app, ref, env). Still immutable, still built-once-each. The build menu picks which env(s) to bake, OR builds all configured envs by default.
- Deploy for env X pulls the `-X` artifact — a pure `s3 cp` + `tar -xzf` + `syncDir`, **no rebuild, no npm, no git** on the deploy side. The proposal's "deploy knows nothing about npm/source" holds.
- **Promote-to-prod integrity:** you deploy to prod *the exact same source commit* verified on staging — the artifacts are separate objects but share the `<sha7>` stem, so "same code, prod config" is provable from the key. This is the honest promote story: identical bytes is impossible (config differs), identical *source* is guaranteed and legible.
- Cost: build produces 2× frontend artifacts. Trivial (a `dist/` is a few MB; the build is the expensive part and per-env `VITE_*` genuinely requires a rebuild anyway — see (b)).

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

---

## 6. What must NOT regress (the backend sequence)

The proposal's backend/deploy wording maps onto **what `deploy.ts` already does** — it does not replace it. Preserve exactly, unchanged:

- `assertNoRolloutInFlight` single-actor guard (UCT-11) and the shared pre-deploy-live snapshot.
- Flyway migrate as a **hard gate** via a fresh task-def revision registered at the new digest (never `RunTask` image-override — see `deploy-sequence.md` "Why the migrate image is baked into a fresh revision").
- Digest-ref assertion (`DIGEST_REF` regex, M4), typed task-def registration (`registerRevisionWithImage` preserving infra shape).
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
- **Two build-at-deploy code paths during migration:** the old rebuild path and the new artifact path coexist until the flip (§8). Acceptable and explicitly time-boxed.

---

## 8. Migration path (ordered; each step ships alone)

Each step is independently shippable and independently revertible. "Blocked on Phase E" = needs the prod account and/or cross-account roles.

**Step 1 — Artifact producer (build writes frontend zip to shared S3). Doable now.**
- Add `frontend/<app>/<ref-slug>-<sha7>-<env>.tar.gz` upload after `buildFrontendApp` in the build path. New helper `src/build/frontend-artifact.ts` (`packArtifact(outDir) → tar.gz`, `uploadArtifact(clients, bucket, key, metadata)`); wire into `buildTargetsForSelection`.
- Bucket + IAM (build-writes) provisioned in infra first (§9).
- **Verify:** run `uct build` for a frontend app; confirm the object appears in S3 with correct key + metadata; confirm existing build/deploy still works unchanged (artifact upload is additive).

**Step 2 — Artifact-sourced frontend deploy path (alongside the rebuild path). Doable now (staging).**
- New path `deployFrontendFromArtifact(clients, env, {app, artifactKey})`: `s3 cp` → `tar -xzf` to a temp dir → existing `syncDir` + `invalidateIndex`. Reuse `deploy-frontend.ts`'s sync/invalidate stages verbatim; only the "produce `outDir`" step changes (download+unpack instead of build).
- A version picker (`listArtifacts(clients, bucket, app, env)` → list-picker rows from key/metadata, newest-first, last N).
- Gate behind a flag/menu entry so the **default stays the rebuild path** until Step 4.
- **Verify:** deploy a frontend to staging from an artifact built in Step 1; diff the served `index.html` stamp and `assets/` against a rebuild — must match.

**Step 3 — Artifact-based frontend rollback. Doable now (staging).**
- Extend the rollback command/menu to offer frontend artifact rollback (pick an older artifact for app+env → Step 2's deploy path). Mirrors `rollbackBackendInteractive` + `rollbackPickerRows`.
- **Verify:** deploy artifact A, then B, then roll back to A from the picker; confirm A's bytes are live (stamp matches A).

**Step 4 — Flip the default. Doable now (staging).**
- Make the artifact path the default frontend deploy; keep the rebuild path reachable via `--rebuild` (escape hatch for "deploy a ref that was never artifacted").
- **Verify:** a plain `uct deploy` of a frontend uses the artifact path end-to-end; `--rebuild` still works.

**Step 5 — (Optional) backend deploy-from-existing-ECR-image picker. Doable now (staging).**
- Let `deploy` select an already-pushed backend/Flyway image from ECR (parse `deployTag`s) instead of only the current run's build. Feeds the unchanged `deployBackend`. Low priority.
- **Verify:** deploy a previously-built ECR image to staging without rebuilding; full `deploy.ts` sequence runs green.

**Step 6 — Remove the rebuild-at-deploy default path. After Steps 1–4 proven on staging.**
- Delete or fully demote the old build-then-deploy frontend wiring in `index.ts`; keep `--rebuild` if still wanted, else remove `buildFrontendApp` from the deploy path entirely.
- **Verify:** full `uct verify` green; a clean staging deploy + rollback cycle works with no rebuild path in the default flow.

**Step 7 — Cross-account role assumption + prod artifacts. BLOCKED ON PHASE E.**
- Add `EnvConfig.deployRoleArn` (or similar); in `clients.ts`, wrap `fromIni(shared-profile)` with `fromTemporaryCredentials`/`AssumeRoleCommand` to reach the prod env account. This is the first `sts:AssumeRole` in the codebase — design it against the real prod account layout, not speculatively.
- Produce `-production` artifacts in `build`; deploy them to prod via the assumed role.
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

1. **Per-env vs runtime config (§4):** confirmed recommendation is per-env artifacts now. Is there appetite in the frontend repos (`community-admin`, `platform-admin`) to move to runtime `/config.json` later? If yes, note it so the `-<env>` suffix is treated as removable, not permanent.
2. **`docs` app:** not provisioned in staging (`environments.ts` omits it) and is Docusaurus (`build/`, not `dist/`), env-agnostic content. Does `docs` even need per-env artifacts, or a single env-agnostic one? Likely single-artifact — special-case it or exclude it from the per-env multiplier.
3. **Artifact retention vs audit:** the audit log records which artifact each deploy used. Is a blanket 90-day S3 expiry safe, or is there a compliance/rollback horizon longer than 90 days? Sets the lifecycle policy.
4. **Backend picker (Step 5):** worth building at all for a solo op, or is "deploy what I just built" sufficient indefinitely? Defer until the asymmetry with the frontend picker is actually felt.
5. **Bucket placement in config:** shared constant vs `EnvConfig.artifacts` block — trivial, but pick one before Step 1 to avoid a later refactor. Recommendation: shared module constant (it is account-level, not env-level).
6. **Promote command:** should there be a first-class `uct promote --from staging --to production <app>` that deploys the prod-baked sibling of the exact artifact live on staging? Nice UX, Phase E, and only meaningful once prod exists. Note as a future affordance, not now.

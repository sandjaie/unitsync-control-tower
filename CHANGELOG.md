# Changelog

All notable changes to this project are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows
[SemVer](https://semver.org/).

This file starts at v0.2.2 — earlier releases (v0.1.0 through v0.2.1) predate
the changelog and are not backfilled beyond the summary below.

## [Unreleased]

## [1.0.0] - 2026-07-13

### Added

- **Full-stack web control tower.** UnitSync Control Tower is now a local
  Next.js/shadcn web console alongside the fallback CLI, sharing one backend.
  Build and Deploy are separated workflows with live GitHub source selection,
  ECR backend/Flyway catalogs, and S3 frontend artifact catalogs, plus a
  centered operation monitor showing live stages, logs, results, and build
  receipts. The old single `src/` tree is split into `backend/`, `cli/`, and
  `web/` workspaces.
- **Web overview and history.** The overview surfaces ECS runtime image
  details, deployment identity, severity, and freshness; a unified Build &
  Deploy history page lazy-loads catalogs and filters a 30-day window; doctor
  preflight checks stream live into the console. A Lyra preset gives the UI a
  sidebar shell and a light/dark theme.
- **Actionable deployment history.** The audit view identifies the component,
  release, operator, final stage, and outcome, with expandable AWS evidence
  (source commits, immutable image refs, ECS revisions, frontend buckets,
  CloudFront distributions) and a verified-vs-attempted rollback distinction.

### Changed

- **BREAKING — the source-built frontend deploy path is removed.** Frontend
  deploys are artifact-only (`deployFrontendFromArtifact`). Command-mode plans
  that request a frontend rebuild now warn and exit instead of building from
  source; frontends-only dry-runs no longer materialize source or probe ECS.
- **UCT owns its ECS task definitions.** Backend and Flyway
  `RegisterTaskDefinition` inputs are rendered in full from committed
  environment facts rather than inherited from the latest revision, so deleted
  SSM references no longer propagate and stall replacement tasks. Runtime
  secret keys are a committed schema checked against Terraform outputs, and a
  new `npm run verify:infra-contract` gate compares UCT-consumed infra facts to
  committed staging config.
- **Authoritative Flyway migration planning.** The selected immutable Flyway
  image runs `info -outputType=json`; UCT scans only migrations Flyway reports
  as Pending, instead of inferring database state from the live backend commit.
  Immutable Flyway releases are preserved by deriving tags from the full
  migration Docker context, reusing existing immutable identity tags, isolating
  unreachable historical commits, and failing closed on an Ignored migration.
- CI requires `npm run verify` before PR merge; adds a repository code-health
  AST report and splits the UCT-30 orchestration and UI complexity hotspots.

### Fixed

- Inline build-and-deploy refuses to ship a reused (tag-resolved) backend
  digest to ECS — inline deploys use only digests captured from their own
  buildx run, restoring the build-digest-provenance invariant.
- Frontend deploy tests no longer write fixture records into the operator's
  real `~/.uct/audit.log`.

### Security

- Every secret `valueFrom` is preflighted (SSM `GetParameters`, Secrets Manager
  `DescribeSecret`) before Flyway registration, backend registration, or
  `UpdateService`, failing closed for missing, inaccessible, or
  scheduled-for-deletion targets without ever reading secret values. The
  account guard now covers frontend S3 uploads as well as backend builds.
- The web console's operation-launch and read API routes require a loopback
  Host, closing a DNS-rebinding CSRF class against the local SSO session; git
  source refs are charset-restricted as defense-in-depth.

## [0.4.0] - 2026-07-09

### Added

- **Unified Ink navigation shell.** Interactive mode is now a single
  screen-stack shell instead of a chain of one-shot `clack` prompts. Menu,
  source-ref, env, build-targets, deploy-plan, confirm, text-input, and
  confirm-quit are all Ink screens behind a persistent header/footer `Frame`,
  with `←` for back on every selection screen. Command-mode `clack` fallbacks
  are retained.
- **Live build/deploy log pane.** Build output (npm and docker) is piped
  line-by-line through `reporter.stageLog` into a scrollable `LogPane` backed
  by a ring buffer, so long builds stay visible and no longer freeze past
  ~500 lines.
- **Frontend build/deploy artifact split.** Frontend builds are packed
  (`tar+gzip`), stamped with provenance metadata, and uploaded to a shared
  per-env S3 artifact bucket. Deploy and rollback can then pull an existing
  artifact and sync+invalidate from it without rebuilding:
  - `listArtifacts` / `downloadAndUnpack` / `deployFrontendFromArtifact`.
  - Artifact picker UI with LIVE-artifact detection and locked rollback rows.
  - Interactive frontend deploy defaults to the artifact path; an empty picker
    hands off to Build rather than building inline.
- **SSO expiry preflight.** Expired AWS SSO sessions are classified up front on
  an interactive preflight and offer `aws sso login`, instead of failing deep
  in a command.

### Changed

- **TypeScript 7.0.2** (the native Go compiler) now performs all builds and
  typechecks. Because TS7 ships no compiler API, `typescript` is aliased to the
  `@typescript/typescript6` shim that `typescript-eslint` requires, and the TS7
  binary lives at `node_modules/typescript-7/bin/tsc`. Both are pinned exact.
  Bare `tsc`/`npx tsc` therefore resolves to the TS6 shim — always typecheck
  through the npm scripts (documented in `AGENTS.md`).
- CI and `engines` aligned on Node 24.
- Frontend builds route through `buildFrontendApp`; dead `TARGETS` /
  `buildFrontendTargets` removed.
- Deploy orchestration extracted into a shared helper used by both command and
  interactive modes.
- Docs removed from the control tower frontend surface (the doc-site app does
  not exist yet).

### Fixed

- Artifact keys for dirty local trees are content-addressed, and the leaked
  temp tarball is cleaned up.
- Artifacts are stamped with the full `uct-version` so the rollback LIVE-lock
  matches across both deploy paths.
- The account guard is now required for every build (frontends upload to S3).
- `recordAudit` is wired into `deployFrontendFromArtifact`.
- `clackReporter` is wired into the frontend rollback deploy call.
- Interactive `--dry-run` is rejected; shell async paths are guarded with an
  `unhandledRejection` net.
- Empty-selection confirm is blocked on multiselect screens; the confirm path
  is gated until the source ref materializes.
- `isSsoExpired` cause-walk is bounded against cyclic error chains.
- Unstamped frontend versions report clearly instead of a bare `unknown`.

### Security

- **Frontend S3 sync refuses to follow symlinks in an artifact.** A poisoned
  artifact carrying `assets/x -> /etc/passwd` could otherwise have uploaded a
  host file's contents to the public frontend bucket; `walkKeys` now rejects any
  non-regular entry before reading it.
- **The app-repo marker is required before uploading a frontend artifact.** A
  frontend-only build with a mistyped `--repo`/`UNITSYNC_REPO` can no longer seed
  a deployable artifact from a directory that isn't the UnitSync app repo.
- `ARTIFACTS_BUCKET` moved into `config/environments.ts` so every AWS resource
  name lives in one file (was in a separate `config/shared.ts`).

## [0.3.0] - 2026-07-08

### Added

- **Deployment identity across all surfaces.** Every build/deploy now carries a
  `<surface>@<version>+<slug>.<sha>` identity derived from the picked source
  ref, matching the app's own identity standard so backend and frontends never
  drift:
  - Frontend deploy stamps `x-amz-meta-uct-version` onto `index.html` and feeds
    `UNITSYNC_*` build env, so the app footer shows the picked ref (not
    `dev`/`detached`).
  - Backend image build bakes `UNITSYNC_VERSION`/`UNITSYNC_SOURCE_REF`/
    `UNITSYNC_COMMIT_SHA` (+ legacy `GIT_SHA`) so `/internal/version` reports the
    picked ref.
- **Frontend status.** `uct status`, `uct status --json`, and the live Dashboard
  gain a FRONTENDS section — per provisioned app: the deployed version identity,
  `index.html` last-modified age, and CloudFront propagation state (including
  invalidation-in-flight, so it reflects whether edges have actually caught up).

### Fixed

- Frontend deploy preflight shows per-check progress instead of a frozen
  `Preflight <app>…` line, and the preflight spinner no longer bleeds into the
  build phase.
- Refreshed stale "infra-gated" scope docs — CAC and Platform Admin frontend
  deploy is live on staging.

## [0.2.2] - 2026-07-06

### Fixed

- Replaced the broken `npm install -g github:owner/repo#tag` install path
  (unreliable for this package's dependency tree — see `docs/GAP-REGISTER.md`
  UCT-7) with a pre-built `.tgz` attached to every GitHub Release. Consumers
  now `gh release download` + `npm install -g <tgz>`.
- Rewrote `scripts/verify-install.mjs` to test the real consumer install path
  (pack, assert tarball contents, install from tarball into a scratch global
  prefix) instead of a proxy check that never reproduced the actual bug.

## [0.2.1] - 2026-07-06

### Fixed

- Attempted fix for the install path above by moving `typescript`,
  `@types/node`, and `@types/react` to `dependencies`. Did not fix the real
  bug (superseded by v0.2.2).

## [0.2.0] - 2026-07-06

### Added

- TUI Phase 3, `--dry-run`, `--json` output, version/release tagging support,
  header-truth pre-commit hook.

### Security

- In-flight rollout guard and durable deploy audit trail.

## [0.1.1] - earlier

### Fixed

- Whole-repo reviewer-lane findings from the initial review pass.

## [0.1.0] - earlier

### Added

- Initial release.

[Unreleased]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.1.0...v0.1.1

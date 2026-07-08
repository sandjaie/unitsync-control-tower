# Changelog

All notable changes to this project are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows
[SemVer](https://semver.org/).

This file starts at v0.2.2 — earlier releases (v0.1.0 through v0.2.1) predate
the changelog and are not backfilled beyond the summary below.

## [Unreleased]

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

[Unreleased]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/sandjaie/unitsync-control-tower/compare/v0.1.0...v0.1.1

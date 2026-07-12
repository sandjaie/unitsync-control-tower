# HANDOFF — UnitSync Control Tower

**Updated:** 2026-07-10
**Read order:** this file → `docs/README.md` → `docs/agent-workflow.md` →
`docs/deploy-sequence.md` → `docs/GAP-REGISTER.md`.

## Current state

Control Tower is a full-stack local operator application. The Next.js console
under `web/` is the primary interface; `uct` under `cli/src/` remains the
fallback CLI. Both use the typed control-plane implementation under
`backend/src/`; the web does not execute the CLI as a subprocess.

Implemented web surfaces:

- Live staging overview for ECS, tasks, health probes, RDS, frontend deploy
  identity, CloudFront state, and latest audit.
- Doctor/preflight and CloudWatch log pages.
- Separate Build and Deploy pages: Build selects a live UnitSync branch or
  release tag and publishes immutable versions; Deploy reads the complete
  paginated backend release history from ECR and frontend artifact history from
  S3, with client-side filters, and never rebuilds source. A backend version
  always means the matching API + Flyway pair; its source commit deterministically
  derives the Flyway content tag (the complete migrations directory + Flyway config/Dockerfile), so
  identical migration sets legitimately reuse one Flyway digest. The
  normal deploy flow runs Flyway first.
- CAC and Platform artifact builds and artifact-selected deploys.
- Background operation status/logs, a centered deployment flight-path window
  for every deploy/migrate/rollback/prune action, an explicit web review path
  for contract-migration findings, structured build receipts for ECR images and
  frontend artifacts, concise structured failure reasons with full stacks
  retained in local run logs, and the shared durable audit trail.
- Backend deploy planning is Flyway-authoritative: the selected immutable
  Flyway image runs `info` against staging, and contract safety scans only the
  versioned migrations Flyway reports as Pending. The same registered task
  definition is reused for the subsequent `migrate` hard gate.
- Responsive desktop and mobile navigation using Next.js, Tailwind, and shadcn.

The web server is local-only (`127.0.0.1`) and staging-only. It has no remote
authentication layer because local operation is the explicit current scope.

## Run it

```bash
cd ~/dev/unitsync-control-tower
npm install
npm --prefix web install
aws sso login --profile unitsync-staging-admin
npm run web:dev
```

Open `http://127.0.0.1:3000`.

Fallback CLI:

```bash
npm run dev
npm run dev -- status --env staging
```

## Architecture invariants

- Add or change operational behavior in `backend/src` first.
- `backend/src/control-tower.ts` is the web operation facade.
- The CLI may own prompts and terminal rendering, never a second AWS/deploy
  implementation.
- All resource identifiers live in `backend/src/config/environments.ts`.
- Every mutation remains behind `assertAccount()` and the established gates.
- Database migration is forward-only; application rollback never implies DB
  rollback.
- Production deliberately throws until it is provisioned and enabled.
- Frontend delivery is provisioned only for CAC and Platform in staging.

## Ground truth

- AWS profile: `unitsync-staging-admin`
- Account: `928747699841`
- Region: `ap-south-1`
- App source default: `~/dev/unitsync`
- Managed source: `~/.uct/unitsync-source.git`
- Shared audit: `~/.uct/audit.log`
- Web run records: `~/.uct/web-runs`

The Build page fetches UnitSync branches and semver release tags from GitHub
using `UNITSYNC_READ_TOKEN`, then resolves the selected ref again from the
managed clone before it builds. The CLI retains its complete `--ref` and
`--repo` selection surface; local-path source selection remains CLI-only.

## Verification before handoff

```bash
npm run verify
pre-commit run --all-files
```

`npm run verify` already includes `web:verify`. Do not treat `npm test` alone as
merge-ready — see Local Sanity Gates in `docs/agent-workflow.md`.

Before a UnitSync application release, also run
`npm run verify:infra-contract` with current staging outputs.

No AWS mutation should be performed for routine frontend verification. Exercise
live read paths, open the typed-confirmation modal, and cancel it.

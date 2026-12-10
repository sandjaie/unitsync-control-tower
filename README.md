# UnitSync Control Tower

The public staging inventory uses fictional resources, an example profile and account
`000000000000`. To operate a real environment, copy
[`staging.example.json`](backend/src/config/staging.example.json) outside this checkout,
fill it from your private infrastructure outputs, and set `UCT_CONFIG_FILE` to its
absolute path before starting the CLI or web backend. Include resource identifiers
and secret ARNs only. AWS credentials stay in the named AWS profile.


The UnitSync deployment control plane. Its primary interface is a local Next.js
operator console; `uct` remains the fallback CLI. Both interfaces call the same
typed TypeScript backend, AWS wrappers, deploy gates, and audit trail.

This repository is separate from the UnitSync application source and the
Terraform/OpenTofu infrastructure repository. It controls those systems but does
not duplicate their application or infrastructure code.

## Repository layout

```text
backend/src/  shared control-plane backend and AWS/build/deploy logic
cli/src/      fallback `uct` command-line interface and terminal rendering
web/          primary Next.js + shadcn operator console
tests/        shared backend and CLI tests
```

`backend/src/control-tower.ts` is the application facade for guarded operations.
The web console invokes it in-process; it never shells out to `uct`. The CLI uses
the same backend modules and only owns terminal-specific input and rendering.

## Run the local console

Prerequisites: Node.js, Docker for image builds, AWS CLI/SSO, and access to the
private UnitSync source repository.

```bash
cd ~/dev/unitsync-control-tower
./scripts/start-web.sh
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The server deliberately
binds to loopback and targets `staging` only. Keep it local; there is no remote
authentication layer yet.

The console provides:

- Live ECS, task, RDS, health-probe, frontend, and latest-audit overview.
- Doctor/preflight checks and recent CloudWatch logs.
- Separate Build and Deploy workflows: build selects a live UnitSync branch or
  release tag and publishes immutable versions; deploy selects those versions
  and never rebuilds source.
- CAC and Platform artifact builds plus artifact-selected S3/CloudFront deploys.
- A focused deployment window with ordered stages and live output for backend,
  frontend, migration, rollback, and prune operations.
- Background run state and logs under `~/.uct/web-runs`.
- The shared durable mutation audit at `~/.uct/audit.log`.

Every web mutation requires typing `staging`. The API also enforces same-origin
requests, one active local run, the AWS account guard, and the backend's deploy
safety gates. Contract migration findings pause before Flyway and require an
explicit in-console review before the operator can proceed. The pending set is
read from `flyway info` against staging RDS using the selected immutable Flyway
image; already-applied migrations are not reviewed again.

## Fallback CLI

```bash
npm run dev                         # interactive CLI
npm run dev -- status --env staging
npm run build && npm link           # expose `uct` on PATH
```

Common commands:

```bash
uct deploy                          # build → migrate → roll → smoke → prune
uct migrate                         # forward-only Flyway gate
uct build --targets backend,flyway
uct status --json
uct logs --since 30
uct doctor --json
uct rollback
uct prune --keep 20
uct deploy --dry-run
uct --version
```

The CLI additionally supports `--ref develop|latest|<tag>|<branch>|<sha>` and
`--repo /path/to/unitsync`. Managed refs use `UNITSYNC_READ_TOKEN` and live in
`~/.uct/unitsync-source.git`; local repos are built as-is. The web Build page
fetches UnitSync branches and semver release tags live from GitHub, then resolves
the selected ref again from the managed mirror before building. The Deploy page
reads the complete paginated backend/Flyway catalog from ECR and frontend
artifact catalogs from S3, then filters them locally. Refresh re-runs those live
reads. Selecting a backend version selects both images, and deployment runs
Flyway before ECS.

## Deploy safety contract

The shared backend preserves the established sequence:

1. Verify the configured AWS profile resolves to the staging account.
2. Refuse a backend deploy while another ECS rollout is in flight.
3. Resolve the selected published backend/Flyway digest pair; contract SQL
   findings fail closed before a migration.
4. Validate task secret references before task placement.
5. Run Flyway as a hard gate from a newly rendered task definition.
6. Register and roll the backend with the ECS circuit breaker.
7. Verify convergence on the intended revision.
8. Smoke `/healthz` and `/readyz`; revert ECS on failure.
9. Prune stale task-definition revisions after success.

Database migrations are forward-only. If migration succeeds and application
rollout fails, fix forward; never roll the database back automatically.

## Configuration and verification

All AWS resource identifiers live in
`backend/src/config/environments.ts`. Do not duplicate them in the web or CLI.

```bash
npm run verify              # merge-blocking local gate (includes install smoke + web:verify)
npm run verify:ci           # CI gate (same as verify, without CLI install smoke)
npm run web:verify          # debug-only subset: web lint/typecheck/Next build
pre-commit run --all-files  # also runs on every commit via hooks
```

`npm test` alone is not enough to merge — see Local Sanity Gates in
`docs/agent-workflow.md`.
Before a UnitSync application release, also run:

```bash
npm run verify:infra-contract
```

See `docs/README.md` for architecture, `docs/deploy-sequence.md` for failure
semantics, and `docs/GAP-REGISTER.md` for explicitly deferred work.

# UnitSync Control Tower (`uct`)

An interactive CLI to **build, deploy, and operate** the UnitSync backend on AWS
(ECS Fargate + ECR + RDS + CloudWatch). This is the operator cockpit — it owns
the deploy *logic* (the GitHub Actions workflow becomes a thin wrapper over it).

> Separate tool, separate deps. Lives at `~/dev/unitsync-control-tower`.

## Why this exists

- One **correct**, typed implementation of the deploy sequence (AWS SDK v3 — no
  jq field-stripping, no CLI-text parsing, no `run-task` image-override trap).
- A "control tower" view: status, logs, health, doctor — plus build/deploy/rollback.
- Supersedes the interim `scripts/aws-ops.sh` (read-only ops) over time.

## Install

```bash
cd ~/dev/unitsync-control-tower
npm install
npm run dev            # interactive (tsx, no build)
# or
npm run build && npm link   # then `uct` anywhere
```

Requires an AWS SSO session for the target profile:

```bash
aws sso login --profile unitsync-staging-admin
```

## Usage

```bash
uct                      # interactive wizard (default env: staging)
uct deploy               # build → migrate gate → register → roll → smoke → prune
uct deploy --ci          # same path, noninteractive (for CI wrapper)
uct deploy --ci --allow-contract-migrations # reviewed override for additive-only violations
uct deploy --skip-migrate # backend-only rollout
uct migrate              # build flyway image + run migration gate only
uct build                # prompt for backend images and/or local frontend artifacts
uct build --targets backend,flyway
uct build --targets frontends
uct status               # service / tasks / RDS / health snapshot
uct logs --since 30      # recent backend CloudWatch logs
uct doctor               # preflight: creds, ECR, service, ALB health-check path, RDS, secret
uct rollback             # revert to the previous task-def revision
uct prune --keep 20      # deregister stale backend/flyway task-def revisions
uct <action> --env staging --repo /path/to/unitsync
```

`--repo` (or `UNITSYNC_REPO`) points at the app repo for docker and frontend builds; defaults to `~/dev/unitsync`.

## Deploy sequence (the safety gates)

1. **Migration safety preflight.** Before Flyway runs, scans candidate migration
   SQL for contract/destructive statements (`DROP`, `RENAME`, `SET NOT NULL`,
   etc.) and requires an explicit confirmation or `--allow-contract-migrations`.
2. **Flyway migrate — hard gate.** Registers a fresh migrate task-def revision at
   the built digest (RunTask can't override an image), runs it, **aborts unless exit 0**.
3. **Register** a new backend task-def revision at the built digest (preserves the
   infra-owned shape via the typed SDK input).
4. **Roll** the service with the deployment **circuit breaker** (auto-rollback on
   the ALB `/healthz` check).
5. **Rollback detection** — if the service settles on a different task-def, the
   breaker reverted it; report failure.
6. **Smoke** `/healthz` + `/readyz` — and on smoke failure **actively re-point** to
   the previous revision (the breaker only reacts to `/healthz`, so a broken
   `/readyz` needs an explicit revert).
7. **Prune** stale backend + Flyway task-definition revisions, keeping the newest
   20 per family by default (`--keep` overrides).

## Scope today

- **Implemented:** build/deploy backend + flyway, migration safety preflight, migrate-only, status, logs, doctor, rollback, prune, CI flags.
- **Working (live staging):** read paths (`status`, `logs`, `doctor`) and backend build/deploy behavior have been exercised against staging.
- **Infra-gated:** frontends (cac/platform/docs) build locally but deploy is blocked
  (S3/CloudFront perms + buckets + CloudFront account gate); production (Phase E).

## Resource registry

All AWS resource names live in `src/config/environments.ts`, sourced from the infra
repo's `dump-staging-outputs.sh --flat`. When infra renames a resource, update there.

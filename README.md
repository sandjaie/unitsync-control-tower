# UnitSync Control Tower (`uct`)

An interactive CLI to **build, deploy, and operate** the UnitSync backend on AWS
(ECS Fargate + ECR + RDS + CloudWatch). This is the operator cockpit — it owns
the deploy *logic* (the GitHub Actions workflow becomes a thin wrapper over it).

> Separate tool, separate deps, its own repo later. Lives at `~/dev/unitsync-deploy-tool` for now.

## Why this exists

- One **correct**, typed implementation of the deploy sequence (AWS SDK v3 — no
  jq field-stripping, no CLI-text parsing, no `run-task` image-override trap).
- A "control tower" view: status, logs, health, doctor — plus build/deploy/rollback.
- Supersedes the interim `scripts/aws-ops.sh` (read-only ops) over time.

## Install

```bash
cd ~/dev/unitsync-deploy-tool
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
uct deploy               # build → migrate gate → register → roll → smoke (+ auto-rollback)
uct build                # build + push selected images to ECR
uct status               # service / tasks / RDS / health snapshot
uct logs                 # recent backend CloudWatch logs
uct doctor               # preflight: creds, ECR, service, ALB health-check path, RDS, secret
uct rollback             # revert to the previous task-def revision
uct <action> --env staging --repo /path/to/UnitSync
```

`--repo` (or `UNITSYNC_REPO`) points at the app repo for docker builds; defaults to `~/dev/UnitSync`.

## Deploy sequence (the safety gates)

1. **Flyway migrate — hard gate.** Registers a fresh migrate task-def revision at
   the built digest (RunTask can't override an image), runs it, **aborts unless exit 0**.
2. **Register** a new backend task-def revision at the built digest (preserves the
   infra-owned shape via the typed SDK input).
3. **Roll** the service with the deployment **circuit breaker** (auto-rollback on
   the ALB `/healthz` check).
4. **Rollback detection** — if the service settles on a different task-def, the
   breaker reverted it; report failure.
5. **Smoke** `/healthz` + `/readyz` — and on smoke failure **actively re-point** to
   the previous revision (the breaker only reacts to `/healthz`, so a broken
   `/readyz` needs an explicit revert).

## Scope today

- **Working (live staging):** build/deploy backend + flyway, status, logs, doctor, rollback.
- **Stubbed:** frontends (cac/platform/docs) build locally but deploy is infra-gated
  (S3/CloudFront perms + buckets + CloudFront account gate); production (Phase E).

## Resource registry

All AWS resource names live in `src/config/environments.ts`, sourced from the infra
repo's `dump-staging-outputs.sh --flat`. When infra renames a resource, update there.

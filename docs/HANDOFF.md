# HANDOFF — UnitSync Control Tower (`uct`)

**To:** the agent picking up this tool.
**Date:** 2026-07-03.
**Read order:** this file → [`docs/README.md`](./README.md) → [`docs/deploy-sequence.md`](./deploy-sequence.md) → [`docs/GAP-REGISTER.md`](./GAP-REGISTER.md). Do NOT re-derive the architecture — it's all there.

---

## TL;DR

`uct` is a TypeScript CLI (the "control tower") that builds/deploys/operates the UnitSync backend on AWS. It is built, typechecks, and has been exercised against staging for read paths plus backend build/deploy behavior. A failed staging backend rollout correctly applied Flyway, then ECS rolled the app back; this confirmed the forward-only DB + app rollback model. This is a standalone git repo at `~/dev/unitsync-control-tower`.

## What is DONE (verified)

- **Scaffold complete** — `src/` architecture per `docs/README.md` §4. `npm install` clean (0 vulns), `npm run typecheck` clean, `npm run build` emits `dist/`.
- **Operator/CI CLI complete for staging scope** — `uct deploy` defaults to full build → migration-safety preflight → migrate → roll → smoke → prune, `uct deploy --ci` is noninteractive, `uct migrate` is true migrate-only, `uct build --targets ...` supports backend/flyway/frontends, `uct prune` keeps task-def revision growth bounded.
- **Frontend deploy works for CAC + Platform (staging)** — interactive `uct` → Deploy → tick CAC / Platform Admin runs build → S3 sync → CloudFront invalidation per app; `--dry-run` previews it. docs-site is deferred (no bucket) and is not part of the frontend surface — it cannot be ticked. See GAP-REGISTER for the follow-ups (`--ci` frontend flag, docs-site provisioning, dedicated Ink panel).
- **Read commands work against LIVE staging:**
  - `npm run dev -- doctor --env staging` → 9/10 checks green (the 10th correctly flags INFRA-GAP-14, circuit breaker disabled).
  - `npm run dev -- status --env staging` → live service/task/RDS/health.
  - Confirmed the ALB target group health-check path **is `/healthz`** (so the circuit breaker can detect bad deploys once enabled).
- **Two full adversarial review passes** on the deploy logic; every would-break + high + medium finding FIXED in code (cross-account ECR `registryId`; migrate registers a fresh flyway revision because RunTask can't override an image; smoke-failure reverts to the *captured* pre-deploy revision; migrate-timeout returns a clean gate-failure; `previousBackendRevision` index-of + exact-family; spinner-leak/double-stop; digest-ref validation; digest captured from buildx metadata; old task-def revisions pruned; contract-migration preflight and fix-forward messaging). Security review: **clean**. Details: `docs/deploy-sequence.md`.

## What is PENDING (your work)

1. **Frontend deploy is DONE for CAC + Platform (staging).** The interactive `uct` → Deploy path lets you tick CAC / Platform Admin; each ticked app runs build → sync to its S3 bucket → CloudFront invalidation. `--dry-run` previews the same (build → sync → invalidate per app). **docs-site is deferred** — no bucket/distribution exists yet, so `frontends.apps.docs` is absent in `config/environments.ts` and `docs` was removed from the frontend surface entirely (it is not a tickable target). Buckets + distributions live in `frontends.apps` (staging populated for `cac` and `platform`).

2. **Production remains out of scope.** `--env production` throws until Epic 62 Phase E/prod stacks are stood up.

## What is OUT OF SCOPE for this tool

- **The GitHub Actions deploy workflow** is a LATER step and belongs in the app repo (`~/dev/unitsync`), not here. The plan: once the `uct deploy` path is proven manually, the workflow becomes a thin wrapper that runs `uct deploy --ci`. Don't build it here.
- **Production** (`--env production`) is not stood up (Epic 62 Phase E) and throws by design.
- **The app-side Epic 62 work** (aws-ops.sh, infra handoff docs) lives on the app repo's integration branch `claude/aws-migration-phase-b` — a different agent/session owns that.

## Ground truth you'll need

- **AWS profile:** `unitsync-staging-admin` (account `928747699841`, region `ap-south-1`). Every SDK client is pinned to it; `assertAccount()` refuses a wrong account.
- **All resource names** are in `src/config/environments.ts`, sourced from the infra repo's `dump-staging-outputs.sh --flat`. That is the ONE place to update when infra renames anything. Do not hardcode resource names elsewhere.
- **The app repo** (for docker/frontend builds) defaults to `~/dev/unitsync`; override with `--repo` or `UNITSYNC_REPO`.
- **Source-ref selection**: `--ref develop|latest|<tag>|<branch>|<sha>` builds
  from a managed read-only clone of unitsync-core (`~/.uct/unitsync-source.git`,
  fetched via `UNITSYNC_READ_TOKEN`), independent of `~/dev/unitsync`.
  `--repo`/`UNITSYNC_REPO` still mean "build this local path as-is" and need no
  token. See `docs/HOW-TO-USE.md`.
- **Naming:** the tool is "UnitSync Control Tower", bin `uct`, folder `unitsync-control-tower`.

## Conventions to keep

- File-header comments (`File:`/`Purpose:`/`Consumers:`/`Feature:`) on every source file — match the existing style.
- Resource names ONLY in `config/environments.ts`.
- Record any gap you find-but-don't-fix in `docs/GAP-REGISTER.md` (ID · title · type · sev · evidence · seed · Status · Addressed-by), same as the app repo's doctrine.
- Never print secret values; the account guard runs before any mutation; deploys are by immutable digest.

## First commands to orient yourself

```bash
cd ~/dev/unitsync-control-tower
git log --oneline            # recent history — the working log of this tool
npm install && npm run typecheck
aws sso login --profile unitsync-staging-admin
npm run dev -- doctor --env staging   # see it work
```

# HANDOFF — UnitSync Control Tower (`uct`)

**To:** the agent picking up this tool.
**Date:** 2026-07-02.
**Read order:** this file → [`docs/README.md`](./docs/README.md) → [`docs/deploy-sequence.md`](./docs/deploy-sequence.md) → [`GAP-REGISTER.md`](./GAP-REGISTER.md). Do NOT re-derive the architecture — it's all there.

---

## TL;DR

`uct` is a TypeScript CLI (the "control tower") that builds/deploys/operates the UnitSync backend on AWS. It's **built, typechecks, builds, and is verified live against staging for the READ paths** (`doctor`, `status`, `logs`). The **write path (`deploy`) is fully implemented and adversarially-review-hardened but has NOT been run live yet** — that's the main pending work. This is a standalone git repo (3 commits, clean tree) at `~/dev/unitsync-deploy-tool`; it will get its own remote later.

## What is DONE (verified)

- **Scaffold complete** — `src/` architecture per `docs/README.md` §4. `npm install` clean (0 vulns), `npm run typecheck` clean, `npm run build` emits `dist/`.
- **Read commands work against LIVE staging:**
  - `npm run dev -- doctor --env staging` → 9/10 checks green (the 10th correctly flags INFRA-GAP-14, circuit breaker disabled).
  - `npm run dev -- status --env staging` → live service/task/RDS/health.
  - Confirmed the ALB target group health-check path **is `/healthz`** (so the circuit breaker can detect bad deploys once enabled).
- **Two full adversarial review passes** on the deploy logic; every would-break + high + medium finding FIXED in code (cross-account ECR `registryId`; migrate registers a fresh flyway revision because RunTask can't override an image; smoke-failure reverts to the *captured* pre-deploy revision; migrate-timeout returns a clean gate-failure; `previousBackendRevision` index-of + exact-family; spinner-leak/double-stop; digest-ref validation). Security review: **clean**. Details: `docs/deploy-sequence.md`.

## What is PENDING (your work)

1. **First live `uct build`** — SAFE (pushes images to ECR, does not touch the service). Run this FIRST to prove the cross-account ECR push works:
   ```bash
   aws sso login --profile unitsync-staging-admin
   npm run dev -- build --env staging --repo ~/dev/UnitSync   # select backend + flyway
   ```
   ⚠️ **UCT-2 (the one unverified dependency):** the ECR repos are in the SHARED account `494506752611`; the deploy role is in staging `928747699841`. The **shared-account repository policy** must grant the staging role `ecr:PutImage` + layer actions, or the push fails at runtime with `denied: not authorized`. If it fails that way, that's an **infra** fix (in `~/infra/unitsync-aws-infra`), not a code bug — the code is correct. Coordinate with the user / infra session.

2. **First live `uct deploy`** — MUTATES staging. Only after `build` is green. It builds fresh images, runs the Flyway migrate hard-gate, registers a backend revision, rolls with the circuit breaker, and smoke-tests (with auto-revert on failure). The user wanted to drive/approve this — confirm before running.

3. **Frontends (cac/platform/docs)** — build is local, deploy is **infra-gated** (no S3/CloudFront perms, platform+docs buckets not applied, CloudFront on an AWS support case). Don't try to wire frontend deploy until infra flips `enable_frontend_deploy` and the buckets exist. `config/environments.ts` `frontends.deployEnabled` is the flag.

4. **Deferred hygiene** (see `GAP-REGISTER.md`): UCT-1 (prune old task-def revisions), UCT-3 (capture the pushed digest from `docker buildx --metadata-file` instead of a tag re-lookup).

## What is OUT OF SCOPE for this tool

- **The GitHub Actions deploy workflow** is a LATER step and belongs in the app repo (`~/dev/UnitSync`), not here. The plan: once the `uct deploy` path is proven manually, the workflow becomes a thin wrapper that runs `uct` in CI. Don't build it here.
- **Production** (`--env production`) is not stood up (Epic 62 Phase E) and throws by design.
- **The app-side Epic 62 work** (aws-ops.sh, infra handoff docs) lives on the app repo's integration branch `claude/aws-migration-phase-b` — a different agent/session owns that.

## Ground truth you'll need

- **AWS profile:** `unitsync-staging-admin` (account `928747699841`, region `ap-south-1`). Every SDK client is pinned to it; `assertAccount()` refuses a wrong account.
- **All resource names** are in `src/config/environments.ts`, sourced from the infra repo's `dump-staging-outputs.sh --flat`. That is the ONE place to update when infra renames anything. Do not hardcode resource names elsewhere.
- **The app repo** (for docker builds) defaults to `~/dev/UnitSync`; override with `--repo` or `UNITSYNC_REPO`.
- **Naming:** the tool is "UnitSync Control Tower", bin `uct`. The folder is still `unitsync-deploy-tool` (the user will rename it later).

## Conventions to keep

- File-header comments (`File:`/`Purpose:`/`Consumers:`/`Feature:`) on every source file — match the existing style.
- Resource names ONLY in `config/environments.ts`.
- Record any gap you find-but-don't-fix in `GAP-REGISTER.md` (ID · title · type · sev · evidence · seed · Status · Addressed-by), same as the app repo's doctrine.
- Never print secret values; the account guard runs before any mutation; deploys are by immutable digest.

## First commands to orient yourself

```bash
cd ~/dev/unitsync-deploy-tool
git log --oneline            # 3 commits: scaffold, docs, (this handoff)
npm install && npm run typecheck
aws sso login --profile unitsync-staging-admin
npm run dev -- doctor --env staging   # see it work
```

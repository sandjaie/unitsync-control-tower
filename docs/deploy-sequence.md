# The Deploy Sequence — deep dive & failure modes

Companion to [`README.md`](./README.md). This is the one path that **mutates live AWS**, so understand it before changing `src/commands/deploy.ts` or `src/aws/ecs.ts`. Every design choice below traces to a specific adversarial-review finding.

## Preconditions (enforced in code)

- **Account guard** — `assertAccount()` runs in `index.ts main()` before any action. A profile resolving to the wrong account aborts before any mutation. Production is unreachable (`resolveEnv('production')` throws).
- **Confirm gate** — the interactive `deploy` path calls `confirmDeploy()` before building/migrating (Flyway migrate is forward-only/irreversible).
- **Digest refs** — `deployBackend` asserts both image refs match `…@sha256:<64 hex>` before mutating (M4). Deploys are by immutable digest, never a mutable tag.
- **Pre-deploy revision captured** — `deployBackend` reads `liveTaskDef()` up front and reverts to *that exact ARN* on smoke failure (H2), not a computed neighbour.

## The stages and how each fails

| Stage | Success | Failure handling |
|-------|---------|------------------|
| **Build + push** | both images pushed, digests resolved via cross-account `registryId` | push denied → surfaces as a docker error (verify UCT-2 repo policy); digest lookup 404 → `No digest…` throw |
| **Migrate (gate)** | flyway revision registered at new digest → RunTask → exit 0 | exit ≠ 0 / null / timeout → **clean `{ok:false, failedStage:'migrate'}`, rollout aborted.** No throw on timeout (D1) |
| **Register backend rev** | new revision ARN (infra shape preserved via typed SDK) | AWS throw → spinner stopped with error, rethrown (nothing rolled yet, safe) |
| **Roll (circuit breaker)** | `update-service` + `services-stable` converge | throw/timeout → `stabilised=false`, spinner stopped ONCE with a truthful message (M1 — no double-stop, no false "converged"); the task-def compare is the real arbiter |
| **Rollback detection** | live task-def == the one we deployed | live ≠ deployed → breaker reverted it (bad `/healthz`) → `failedStage:'circuit-breaker-rollback'` |
| **Smoke `/healthz`+`/readyz`** | both 200 → **done** | not 200 → revert to `preDeployLive`; verify the revert landed (`live === preDeployLive`) before claiming ✔ (M5); if no distinct prior revision, report the bad revision is LIVE |

## Why the migrate image is baked into a fresh revision (the sharpest bug caught)

ECS `RunTask` **cannot override a container's image** — `containerOverrides` only accepts `command`, `environment`, `cpu`, `memory`, `resourceRequirements`. The naive approach (run the flyway *family* and override the image) silently runs the **stale baked image** — the migration gate would pass on old migrations while the new ones never apply, then the backend rolls out against an un-migrated DB. So the tool **registers a fresh flyway task-def revision at the new digest first**, then runs *that* ARN. Env (`FLYWAY_URL`/`FLYWAY_USER`) is a legitimate `containerOverride`; the image is not.

## Why `previousBackendRevision` uses index-of, not find-first

`ListTaskDefinitions` `familyPrefix` is a **prefix** match and DESC sorts by family-name-then-revision. "First ARN that isn't the current one" returns a *newer* revision when the current one isn't the newest (e.g. after a breaker rollback left a newer ACTIVE revision behind). So the function (a) filters to the **exact** family and (b) takes the element **after** the given ARN in the DESC list. Used by manual `rollback`; the deploy smoke-failure path uses the captured `preDeployLive` instead (more robust).

## Cross-account ECR (UCT-2)

The ECR repos live in the **shared** account `494506752611`; the deploy runs as the **staging** account `928747699841` role. Two consequences:
1. **Digest lookup** must pass `registryId: '494506752611'` or it queries the wrong (staging) registry → fixed in `aws/ecr.ts imageDigest`.
2. **Push** requires the shared-account **repository policy** to grant the staging role `ecr:PutImage` + layer actions. The code is correct; this is an **infra verification** (UCT-2) — a missing policy surfaces only at first push as `denied: not authorized`.

## Deferred / hygiene

- **UCT-1** — every deploy registers a new backend + flyway revision; nothing deregisters old ones. Add pruning (keep last N) before this runs at high frequency.
- **UCT-3** — digest is resolved by re-querying ECR by the SHA tag after push; capture it from `docker buildx --metadata-file` to close the narrow same-SHA-concurrent-build race.
- **INFRA-GAP-14** (app repo) — the circuit breaker isn't declared on `aws_ecs_service.backend`; the tool sets it on every roll as belt-and-suspenders, but infra should own it durably.

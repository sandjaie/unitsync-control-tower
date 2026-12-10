# The Deploy Sequence — deep dive & failure modes

Companion to [`README.md`](./README.md). This is the one path that **mutates live AWS**, so understand it before changing `backend/src/commands/deploy.ts`, `backend/src/commands/deploy-stages.ts`, `backend/src/aws/ecs.ts`, or the shared operation facade. `deploy.ts` owns the ordered gate orchestration; `deploy-stages.ts` holds the extracted stage implementations (secret preflight, register, roll/watch, verify settled, smoke-with-rollback). Every design choice below traces to a specific adversarial-review finding.

The web console and fallback terminal views are purely presentational adapters over the `DeployReporter` seam; every gate, conditional, digest check, pre-deploy-live capture, and rollback path below is shared and unchanged by the chosen interface.

## Preconditions (enforced in code)

- **Account guard** — `assertAccount()` runs before every AWS-backed operation in both the shared web facade and CLI dispatch. A profile resolving to the wrong account aborts before any mutation. Production is unreachable (`resolveEnv('production')` throws).
- **Single-actor guard (UCT-11)** — `deployBackend` refuses to start while a rollout is in flight (more than one deployment, or a sole deployment still `IN_PROGRESS` — e.g. the tail of a breaker rollback): two interleaved rolls would make breaker-rollback arbitration unanswerable. The same snapshot supplies the pre-deploy revision, so clearance and capture cannot disagree. Scope: `uct rollback` deliberately bypasses the guard (operator escape hatch), and `uct migrate` (migrate-only) is deliberately unguarded — it issues no `UpdateService`, and Flyway serializes concurrent migrations via its own DB lock. Residual: the guard is detect-and-refuse, not a lease — a second deploy whose check runs before the first deploy's `UpdateService` (i.e. during its migrate+register phase) still interleaves.
- **Audit trail (UCT-5)** — every deploy/migrate/rollback/prune run appends one JSON line (timestamp, user, env, action, images, git SHA, pre-deploy revision, deployed/rolled-back revisions, outcome, failed stage) to `~/.uct/audit.log` (`UCT_AUDIT_DIR` overrides; dir 0700/file 0600); `--ci` also emits it on stdout for the wrapper to capture. Runs that end in a THROWN refusal or error during the mutation phase are recorded too (`detail: "threw: …"`); runs cancelled before mutating (confirm gate, preflight block, build failure, flag validation) append nothing. Audit writes never fail an operation. Scope note: `uct build` pushes images but is not audited — the pushed tags in ECR are its record.
- **Confirm gate** — write commands prompt by default before building/migrating/rolling (Flyway migrate is forward-only/irreversible). `--yes`/`--ci` bypasses prompts for automation.
- **Authoritative Flyway plan + migration safety** — the selected immutable Flyway image first runs `flyway info -outputType=json` against the target RDS schema. UCT reads that exact ECS task's CloudWatch stream and scans only versioned rows whose Flyway state is `Pending`; already-successful migrations are never reclassified from the live backend Git SHA. Any `Ignored` migration, invalid/missing JSON, failed info task, unmappable pending filepath, or unreadable task logs fails closed. A contract finding requires the web console's typed review-and-relaunch or the explicit `--allow-contract-migrations` CLI override.
- **Digest refs** — `deployBackend` asserts both image refs match `…@sha256:<64 hex>` before mutating (M4). Deploys are by immutable digest, never a mutable tag.
- **Pre-deploy revision captured** — `deployBackend` reads `liveTaskDef()` up front and reverts to *that exact ARN* on smoke failure (H2), not a computed neighbour.
- **UCT-owned task shape** — backend and Flyway definitions are rendered from committed specs plus `EnvConfig` resource facts. Registration never clones a prior revision.
- **Secret-reference preflight** — before Flyway or backend registration, every SSM `valueFrom` is checked with `GetParameters` and every Secrets Manager target with `DescribeSecret`. Missing, inaccessible, or scheduled-for-deletion targets abort before task placement.

## The stages and how each fails

| Stage | Success | Failure handling |
|-------|---------|------------------|
| **Flyway migration plan** | selected Flyway image reports schema version and Pending versioned rows as JSON | failed info task, unreadable/incomplete CloudWatch output, or invalid JSON fails closed before DB or service mutation; the registered selected-image task definition is reused by `migrate` |
| **Migration safety preflight** | only Flyway-Pending files contain no `DROP`/`RENAME`/contract `NOT NULL` statements | prints a policy-violation block and requires a typed web review or `--allow-contract-migrations`; zero pending migrations passes immediately |
| **Build + push** | new images use digests captured from `docker buildx --metadata-file`; Build-only retries may reuse an existing immutable content tag | resolved repo fails the app-repo marker check → explicit throw before any build; push denied → surfaces as a docker error (shared ECR repo policy/IAM); missing metadata digest → explicit throw; inline build+deploy refuses any tag-resolved reuse and directs the operator to the published Deploy catalog |
| **Secret-reference preflight** | every backend `valueFrom` target exists and is reachable | `failedStage:'secret-preflight'`; no migration, task registration, or `UpdateService` occurs |
| **Migrate (gate)** | flyway revision registered at new digest → RunTask → exit 0 | exit ≠ 0 / null / timeout → **clean `{ok:false, failedStage:'migrate'}`, rollout aborted.** No throw on timeout (D1) |
| **Register backend rev** | new revision ARN from the already-rendered UCT spec | AWS throw → spinner stopped with error, rethrown (nothing ROLLED yet — but a migration may already be applied; the forward-only notice fires and the thrown run is audit-logged) |
| **Roll (circuit breaker)** | `update-service` + rollout watcher sees the service stabilise on the target revision | `update-service` itself failing → `failedStage:'roll'` with the AWS error (no misdiagnosis as a breaker rollback); watcher prints compact ECS deployment progress with ~1-minute checkpoints plus fresh backend log lines; if the target revision disappears (after having been seen), it stops waiting early and the task-def compare reports rollback |
| **Rollback detection** | live task-def == the one we deployed | live ≠ deployed → breaker reverted it (bad `/healthz`) → `failedStage:'circuit-breaker-rollback'`. If the verification READ itself fails (transient AWS error after a migration may already be applied), fail closed → `failedStage:'post-roll-verify'` + the forward-only notice (with the revision marked unverified) + "check `uct status` NOW" |
| **Rollout-timeout arbiter** | watcher converged, or the service has verifiably SETTLED on the new revision (single PRIMARY deployment, counts matched, rollout completed) | watcher timed out AND the settled check fails → `failedStage:'rollout-timeout'` — never "smoke green" on a still-rolling service (the desired task-def alone proves nothing) |
| **Smoke `/healthz`+`/readyz`** | both 200 → **done** | not 200 → revert to `preDeployLive`; verify the revert landed (`live === preDeployLive`) before claiming ✔ (M5); if no distinct prior revision, report the bad revision is LIVE |
| **Prune** | old backend + Flyway ACTIVE task-def revisions deregistered; newest 20 kept by default (the currently-live revision is never deregistered) | failure warns but does not flip an already-successful deploy to failed |

## Why the migrate image is baked into a fresh revision (the sharpest bug caught)

ECS `RunTask` **cannot override a container's image** — `containerOverrides` only accepts `command`, `environment`, `cpu`, `memory`, `resourceRequirements`. The naive approach (run the flyway *family* and override the image) silently runs the **stale baked image** — the migration gate would pass on old migrations while the new ones never apply, then the backend rolls out against an un-migrated DB. So the tool **renders and registers a fresh Flyway task-def revision at the new digest first**, then runs *that* ARN. Env (`FLYWAY_URL`/`FLYWAY_USER`) is a legitimate `containerOverride`; the image is not.

## Why DB migration rollback is not implemented

Flyway migrations are forward-only. If Flyway succeeds and the backend rollout
later fails, `uct` rolls back only the ECS service. The DB stays migrated. This
is intentional: auto-rollback can destroy data written during the failed rollout
window. Safety comes from UnitSync's additive-only migration policy, where the
previous backend must tolerate the new schema. `uct` now prints a fix-forward
notice after post-migrate app failures and warns before the gate if candidate
migration SQL appears to violate that policy.

## Why `previousBackendRevision` uses index-of, not find-first

`ListTaskDefinitions` `familyPrefix` is a **prefix** match and DESC sorts by family-name-then-revision. "First ARN that isn't the current one" returns a *newer* revision when the current one isn't the newest (e.g. after a breaker rollback left a newer ACTIVE revision behind). So the function (a) filters to the **exact** family and (b) takes the element **after** the given ARN in the DESC list. Used by manual `rollback`; the deploy smoke-failure path uses the captured `preDeployLive` instead (more robust).

## Cross-account ECR (UCT-2)

The ECR repos live in the **shared** account `222222222222`; the deploy runs as the **staging** account `000000000000` role. Two consequences:
1. **ECR read calls** must pass `registryId: '222222222222'` or they query the wrong (staging) registry. Inline build+deploy accepts only digests captured from that buildx run. The separate published-release catalog resolves immutable tags to digests deliberately; Build-only retries may do the same to skip an already-published content tag.
2. **Push** requires the shared-account **repository policy** to grant the staging role `ecr:PutImage` + layer actions. This was verified by the first live staging deploy (UCT-2 closed); future `denied: not authorized` errors should be treated as IAM/repo-policy regressions.

## Deferred / hygiene

- **UCT-1** — closed. Successful deploy/migrate paths prune stale backend + Flyway task-definition revisions, and `uct prune --keep N` is available as an operator command.
- **UCT-3** — closed. Docker build uses `buildx --metadata-file` and unique tags, then deploys the captured digest ref.
- **UCT-4** — closed. Contract-migration preflight scans only the selected image's Flyway-Pending SQL before `migrate` and blocks unless the web review or `--allow-contract-migrations` is explicit.
- **INFRA-GAP-14** (app repo) — the circuit breaker isn't declared on `aws_ecs_service.backend`; the tool sets it on every roll as belt-and-suspenders, but infra should own it durably.

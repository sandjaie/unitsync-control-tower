# UnitSync Control Tower (`uct`) — Agent & Developer Guide

> **Read this first.** If you are an AI agent or a developer picking this project up cold, this doc is the orientation. It explains *what this is*, *why it exists*, *how it's built*, *what works today*, and *what's deliberately deferred*. Deeper per-topic docs live alongside this file.

---

## 1. What this is (in one paragraph)

`uct` (**UnitSync Control Tower**) is an interactive CLI — the operator cockpit — for **building, deploying, and operating the UnitSync backend on AWS** (ECS Fargate + ECR + RDS + CloudWatch). It owns the deploy *logic* in one correct, typed place (AWS SDK v3). It is a **separate project** from the main UnitSync app repo (`~/dev/unitsync`) and from the infra repo (`~/infra/unitsync-aws-infra`) — it sits *above* both as the control plane. Today it lives at `~/dev/unitsync-control-tower`.

## 2. Why it exists (the decisions behind it)

This is part of **UnitSync Epic 62 — the DigitalOcean → AWS migration**, Phase B (build & deploy pipeline). The reasoning that led here:

- **Terraform provisions runtime resources; UCT owns deploy artifacts.** Terraform seeds the ECS task definitions at creation and publishes role, family, log, secret, and network facts. UCT renders the complete backend and Flyway task-definition shapes from committed environment config and registers every deploy revision. Terraform's `ignore_changes = [container_definitions]` therefore prevents it from fighting the deploy pipeline over UCT-owned fields.
- **A control tower, not a bash script.** An earlier bash MVP (`scripts/aws-ops.sh` in the app repo) proved the read-only ops surface. This tool supersedes it: a real TypeScript CLI using the AWS SDK directly is far more robust than parsing CLI text output, and it can own the *write* side (deploy) that `aws-ops.sh` deliberately excluded.
- **"Use the tool first, then the GitHub workflow."** The operator drives deploys by hand through this tool to prove the AWS path. *Later*, the GitHub Actions deploy workflow becomes a **thin wrapper** that runs this same tool in CI (`uct deploy --ci`) — one implementation of the deploy logic, no duplication, no YAML+jq bugs.
- **TypeScript + @clack/prompts.** The whole ecosystem is TypeScript; clack drives the wizard flows, and staying in one language keeps agents productive. (An Ink live-dashboard was considered and dropped — the dependency stack was removed in 2026-07 after sitting unused; re-add it only together with an actual dashboard.)

## 3. The deploy sequence (and why each gate exists)

The heart of the tool. Every gate here came from an **adversarial review** — they are not decorative:

0. **Single-actor guard.** `uct deploy` refuses to start while another rollout is in flight on the service (UCT-11); every run — including refused/thrown ones — lands in the local audit log (UCT-5).
1. **Migration safety preflight.** Before anything is built, scan candidate app-repo migration SQL (including uncommitted working-tree changes — the build bakes the working tree) for UnitSync additive-only policy violations (`DROP`, `RENAME`, contract `NOT NULL`, enum removal). A finding requires confirmation or explicit `--allow-contract-migrations`; CI fails closed without it. Failing before the build means a blocked deploy costs seconds, not a full image build.
2. **Build** both images to ECR by immutable digest. Backend (`backend/Dockerfile`, **repo-root** context) and Flyway (`backend/flyway.Dockerfile`, **`backend/`** context — the two contexts are OPPOSITE). Both use `docker buildx build --platform linux/amd64 --metadata-file` so the deploy ref comes from the digest just pushed, not a tag re-lookup.
3. **Secret-reference preflight.** Render the committed backend task definition, resolve every SSM/Secrets Manager `valueFrom`, and abort before Flyway or service mutation when a target is missing or inaccessible.
4. **Flyway migrate — HARD GATE.** Render and validate a fresh Flyway task-def revision at the new digest, then RunTask and require exit 0. A null/never-started exit is a failure; a timeout returns a clean gate-failure (not a throw).
5. **Register** the already-rendered backend task definition at the built digest. No prior revision is described or used as a source of shape.
6. **Roll** the service with the deployment **circuit breaker** (`rollback: true`) — a task that fails its ALB `/healthz` check auto-reverts. An `UpdateService` failure is its own failure stage (`roll`), never misread as a breaker rollback.
7. **Rollback detection** — if the service settles on a *different* task-def than we deployed, the breaker reverted it → report failure.
8. **Rollout-timeout arbiter.** If the rollout watcher did not see convergence, the deploy only proceeds when the service has verifiably SETTLED on the new revision (single PRIMARY deployment, counts matched, rollout completed). The service's *desired* task-def alone proves nothing — without this, a slow rollout could smoke-test against old tasks and report a false success.
9. **Smoke** `/healthz` + `/readyz`. The breaker only reacts to `/healthz`, so a broken `/readyz` passes the ALB but fails here — on smoke failure the tool **actively reverts to the pre-deploy revision it captured up front** (not a computed neighbour).
10. **Prune** old backend + Flyway task-definition revisions after a successful migrate/deploy, keeping the newest 20 ACTIVE revisions per family by default (never the revision currently live).

## 4. Architecture (module map)

```
src/
├── index.ts              entry — account guard, interactive/command dispatch
├── audit.ts              JSON-line audit trail for every mutating run (~/.uct/audit.log)
├── cli/
│   └── args.ts           argv parsing (flags, targets, validation) — no side effects
├── config/
│   ├── environments.ts   SINGLE SOURCE OF TRUTH for every AWS resource name (from infra outputs); ARTIFACTS_BUCKET too (account-level)
│   └── infra-contract.ts parses flat infra outputs + detects committed-registry drift
├── aws/                  thin, typed SDK wrappers — one concern each
│   ├── clients.ts        profile-pinned SDK client factory + assertAccount() guard
│   ├── ecs.ts            owned task specs, secret preflight, register, migrate gate, roll/wait/prune
│   ├── ecr.ts            cross-account auth token + digest→tags lookup (registryId!)
│   ├── alb.ts            target-group health-check path read
│   ├── logs.ts           CloudWatch reads
│   ├── health.ts         /healthz + /readyz probes
│   ├── artifacts.ts      list/download frontend artifacts from the shared bucket + LIVE-lock rollback rows (GetObject + untar)
│   └── status.ts         read-only service/task/RDS/secret status + per-app frontend deploy identity/CloudFront state
├── build/
│   ├── docker.ts         docker buildx/push (the two opposite contexts, amd64, GIT_SHA + UNITSYNC_* identity build-args on backend)
│   ├── source-ref.ts     managed read-only clone of unitsync-core + --ref resolution
│   ├── frontends.ts      cac/platform build (buildFrontendApp: bakes per-env VITE_*); the one env-aware frontend builder
│   ├── frontend-artifact.ts  producer: artifact key/metadata + pack (tar.gz) + upload to the shared S3 bucket
│   ├── deployment-env.ts UNITSYNC_* build/identity env from a SourceRef (feeds the #963 footer + the S3 stamp)
│   └── frontend-identity.ts  index.html deploy-stamp body, reusing #963's slugify/versionFrom from the worktree
├── commands/             one file per user action — orchestration, no raw SDK
│   ├── deploy.ts         THE deploy sequence (all the gates above) + migrate-only
│   ├── dry-run.ts        --dry-run previews (read-only "what would this do")
│   ├── migration-safety.ts  additive-only SQL preflight before Flyway
│   ├── build.ts  status.ts  logs.ts  doctor.ts  rollback.ts  prune.ts
└── ui/
    ├── wizard.ts         command-mode @clack prompts (build/deploy target selection, confirm, source-ref) + shared option-builders/types
    ├── shell/            the unified Ink nav shell — the primary interactive entry (runShell)
    │   ├── Shell.tsx         screen-stack driver: mounts selection screens, unmounts+runs heavy views, remounts
    │   ├── screen-stack.ts   pure stack model (push/pop/replace/breadcrumb, tested)
    │   ├── Frame.tsx         persistent header (env·region·breadcrumb) + footer (HelpBar) on every screen
    │   ├── MenuScreen/SourceRefScreen/EnvScreen/DeployPlanScreen/BuildTargetsScreen.tsx  Ink selection screens
    │   ├── ConfirmScreen/ConfirmQuitScreen/TextInputScreen.tsx  confirm gate, root-quit confirm, custom-ref entry
    │   ├── text-input-state.ts  pure text-input reducer (tested)
    │   ├── log-buffer.ts     pure scroll-window math for the LogPane (tested, incl. >500-line regression)
    │   └── LogPane.tsx       fixed scrollable pane for captured docker/npm build output
    ├── theme.ts          banner, glyphs, emerald accent — the "wow"
    ├── format.ts         shared display formatters (shortArn)
    ├── help-bar.tsx      shared context-aware navigation help bar (every Ink screen)
    ├── dashboard/
    │   ├── snapshot-diff.ts  pure diff/events/stage-inference for the live dashboard (all tested)
    │   └── Dashboard.tsx     Ink render layer + runDashboard (interactive Status)
    └── deploy-view/
        ├── reporter.ts       DeployReporter seam — clackReporter (--ci/non-TTY, byte-identical) vs. inkDeployReporter
        ├── deploy-state.ts   pure reducer: DeployEvent -> DeployViewState (tested, no rendering)
        ├── DeployView.tsx    Ink render layer — stage tracker, roll-log pane, HelpBar, Esc to back out
        └── run.ts            mounts DeployView, wires inkDeployReporter, resolves DeployViewOutcome on finish/Esc
```

**Golden rule:** AWS resource names live ONLY in `config/environments.ts`. They come from the infra repo's `dump-staging-outputs.sh --flat`. When infra renames a resource, that file is the one place to change.

The executable contract is `npm run verify:infra-contract`: it compares every consumed
flat staging output with the committed registry and blocks UnitSync releases on drift.
Use `-- --input <file>` with a complete operator-provided flat dump when AWS SSO is not
available to the release agent.

## 5. What works today vs. what's deferred

| Area | State |
|------|-------|
| `uct doctor` / `status` / `logs` | ✅ Working live against staging (SDK reads) |
| `uct build` / `deploy` backend + flyway | ✅ Implemented + review-hardened; write path exercised against staging |
| Migration safety preflight | ✅ Implemented; warns/blocks on contract SQL before Flyway |
| `uct deploy --ci` / `--yes` / target flags | ✅ Implemented for future CI wrapper and operator automation |
| `uct rollback` | ✅ Implemented (verifies the revert landed) |
| `uct prune` / post-success pruning | ✅ Implemented; keeps newest 20 task-def revisions by default |
| Frontend deploy — CAC + Platform Admin | ✅ Interactive `uct` → Deploy → tick CAC / Platform Admin runs build → S3 sync → CloudFront invalidation per app; `--dry-run` previews it |
| Frontend deploy — docs-site | ⛔ Not provisioned and not a supported UCT build/deploy target. See GAP-REGISTER |
| Production env | ⛔ Not stood up (Epic 62 Phase E) — `--env production` throws by design |
| GitHub Actions wrapper | ⏳ Later — the workflow will call `uct` in CI |

## 6. Running it

```bash
aws sso login --profile unitsync-staging-admin   # required session
cd ~/dev/unitsync-control-tower && npm install
npm run dev -- doctor --env staging              # tsx, no build
# or: npm run build && npm link  →  uct doctor
```

`--repo <path>` (or `UNITSYNC_REPO`) points builds at a local app repo, as-is,
no fetch (default `~/dev/unitsync`). `--ref develop|latest|<tag>|<branch>|<sha>`
instead builds from a managed read-only clone of unitsync-core, fetched via
`UNITSYNC_READ_TOKEN`; `--ref` and `--repo`/`UNITSYNC_REPO` are mutually
exclusive. See `docs/HOW-TO-USE.md`.

## 7. Known gaps

See [`GAP-REGISTER.md`](GAP-REGISTER.md) — open work at the top, waivers next, closed history collapsed below. Currently open: UCT-13 (doctor exit code). Standing waiver: UCT-9 (branch protection — operator decision). Everything else (UCT-1..8, 10..12) is closed with evidence. Related infra gaps (in the **app repo** register): INFRA-GAP-13 (ECS Exec off), INFRA-GAP-14 (circuit breaker not declared on the service — the tool sets it per-roll).

## 8. Related docs (across the three repos)

- **This tool:** `README.md` (usage), `AGENTS.md`, `docs/GAP-REGISTER.md`, `docs/agent-workflow.md`, `.agents/` (reviewer-agent lane definitions), `docs/` (this).
- **App repo (`~/dev/unitsync`):** `docs/infra/aws/aws-architecture.md` §7 (the CI/CD spec this implements), `docs/infra/aws/62-phase-b-infra-prerequisites.md` (what infra had to deliver), `_bmad-output/planning-artifacts/epics/epic-62.md` (the migration epic).
- **Infra repo (`~/infra/unitsync-aws-infra`):** `docs/guides/github-actions-oidc-and-environments.md`, `dump-staging-outputs.sh` (the source of `config/environments.ts`).

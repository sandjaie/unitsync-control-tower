# UnitSync Control Tower (`uct`) — Agent & Developer Guide

> **Read this first.** If you are an AI agent or a developer picking this project up cold, this doc is the orientation. It explains *what this is*, *why it exists*, *how it's built*, *what works today*, and *what's deliberately deferred*. Deeper per-topic docs live alongside this file.

---

## 1. What this is (in one paragraph)

`uct` (**UnitSync Control Tower**) is an interactive CLI — the operator cockpit — for **building, deploying, and operating the UnitSync backend on AWS** (ECS Fargate + ECR + RDS + CloudWatch). It owns the deploy *logic* in one correct, typed place (AWS SDK v3). It is a **separate project** from the main UnitSync app repo (`~/dev/UnitSync`) and from the infra repo (`~/infra/unitsync-aws-infra`) — it sits *above* both as the control plane. Today it lives at `~/dev/unitsync-deploy-tool` and will become its own git repo.

## 2. Why it exists (the decisions behind it)

This is part of **UnitSync Epic 62 — the DigitalOcean → AWS migration**, Phase B (build & deploy pipeline). The reasoning that led here:

- **The app repo owns build + deploy; the infra repo owns the runtime shape.** The ECS task-def *image tag* is a *release pointer*, not infrastructure — so the deploy pipeline (this tool) registers new task-def revisions, and Terraform `ignore_changes` the image so it never reverts a deployed revision. (See the app repo's `docs/infra/aws/62-phase-b-infra-prerequisites.md`.)
- **A control tower, not a bash script.** An earlier bash MVP (`scripts/aws-ops.sh` in the app repo) proved the read-only ops surface. This tool supersedes it: a real TypeScript CLI using the AWS SDK directly is far more robust than parsing CLI text output, and it can own the *write* side (deploy) that `aws-ops.sh` deliberately excluded.
- **"Use the tool first, then the GitHub workflow."** The operator drives deploys by hand through this tool to prove the AWS path. *Later*, the GitHub Actions deploy workflow becomes a **thin wrapper** that runs this same tool in CI (`uct deploy --ci`) — one implementation of the deploy logic, no duplication, no YAML+jq bugs.
- **TypeScript + Ink + @clack/prompts.** The whole ecosystem is TypeScript; the modern TUI libraries (Ink for live dashboards, clack for gorgeous wizards) are the 2026 standard, and staying in one language keeps agents productive.

## 3. The deploy sequence (and why each gate exists)

The heart of the tool. Every gate here came from an **adversarial review** — they are not decorative:

1. **Build** both images to ECR by immutable digest. Backend (`backend/Dockerfile`, **repo-root** context) and Flyway (`backend/flyway.Dockerfile`, **`backend/`** context — the two contexts are OPPOSITE). Both `--platform linux/amd64` (Fargate defaults x86_64; an arm64 image = `exec format error`).
2. **Flyway migrate — HARD GATE.** RunTask *cannot* override a container image (only command/env/cpu/memory), so the tool **registers a fresh migrate task-def revision at the new digest first**, then runs it with `FLYWAY_URL`(JDBC)/`FLYWAY_USER` env overrides (`FLYWAY_PASSWORD` is a task-def secret). **Rollout proceeds only on exit 0**; a null/never-started exit is a failure; a timeout returns a clean gate-failure (not a throw).
3. **Register** a new backend task-def revision at the built digest — preserving the entire infra-owned shape (secrets, roles, log config) via the *typed* SDK input (no jq field-stripping).
4. **Roll** the service with the deployment **circuit breaker** (`rollback: true`) — a task that fails its ALB `/healthz` check auto-reverts.
5. **Rollback detection** — if the service settles on a *different* task-def than we deployed, the breaker reverted it → report failure.
6. **Smoke** `/healthz` + `/readyz`. The breaker only reacts to `/healthz`, so a broken `/readyz` passes the ALB but fails here — on smoke failure the tool **actively reverts to the pre-deploy revision it captured up front** (not a computed neighbour).

## 4. Architecture (module map)

```
src/
├── index.ts              entry — parse argv, account guard, interactive/command dispatch
├── config/
│   └── environments.ts   SINGLE SOURCE OF TRUTH for every AWS resource name (from infra outputs)
├── aws/                  thin, typed SDK wrappers — one concern each
│   ├── clients.ts        profile-pinned SDK client factory + assertAccount() guard
│   ├── ecs.ts            register-revision, migrate gate, roll, waiters, previous-revision
│   ├── ecr.ts            cross-account auth token + digest lookup (registryId!)
│   ├── logs.ts           CloudWatch reads
│   ├── health.ts         /healthz + /readyz probes
│   └── status.ts         read-only service/task/RDS/secret status
├── build/
│   └── docker.ts         docker build/push (the two opposite contexts, amd64, GIT_SHA)
├── commands/             one file per user action — orchestration, no raw SDK
│   ├── deploy.ts         THE deploy sequence (all the gates above)
│   ├── build.ts  status.ts  logs.ts  doctor.ts  rollback.ts
└── ui/
    ├── wizard.ts         @clack/prompts flows (action menu, target selection, confirm)
    └── theme.ts          banner, glyphs, emerald accent — the "wow"
```

**Golden rule:** AWS resource names live ONLY in `config/environments.ts`. They come from the infra repo's `dump-staging-outputs.sh --flat`. When infra renames a resource, that file is the one place to change.

## 5. What works today vs. what's deferred

| Area | State |
|------|-------|
| `uct doctor` / `status` / `logs` | ✅ Working live against staging (SDK reads) |
| `uct build` / `deploy` backend + flyway | ✅ Implemented + review-hardened; **deploy path pending a first manual live run** |
| `uct rollback` | ✅ Implemented (verifies the revert landed) |
| Frontends (cac/platform/docs) | ⛔ Build is local Vite/Docusaurus; **deploy is infra-gated** (no S3/CloudFront perms yet, platform+docs buckets not applied, CloudFront on an AWS support case) |
| Production env | ⛔ Not stood up (Epic 62 Phase E) — `--env production` throws by design |
| GitHub Actions wrapper | ⏳ Later — the workflow will call `uct` in CI |

## 6. Running it

```bash
aws sso login --profile unitsync-staging-admin   # required session
cd ~/dev/unitsync-deploy-tool && npm install
npm run dev -- doctor --env staging              # tsx, no build
# or: npm run build && npm link  →  uct doctor
```

`--repo <path>` (or `UNITSYNC_REPO`) points docker builds at the app repo (default `~/dev/UnitSync`).

## 7. Known gaps

See [`../GAP-REGISTER.md`](../GAP-REGISTER.md): UCT-1 (task-def revision growth), UCT-2 (cross-account ECR **repo policy** must grant the staging role push — infra verification before the first live push), UCT-3 (digest resolved by tag re-lookup). Related infra gaps (in the **app repo** register): INFRA-GAP-13 (ECS Exec off), INFRA-GAP-14 (circuit breaker not declared on the service — the tool sets it per-roll).

## 8. Related docs (across the three repos)

- **This tool:** `README.md` (usage), `GAP-REGISTER.md`, `docs/` (this).
- **App repo (`~/dev/UnitSync`):** `docs/infra/aws/aws-architecture.md` §7 (the CI/CD spec this implements), `docs/infra/aws/62-phase-b-infra-prerequisites.md` (what infra had to deliver), `_bmad-output/planning-artifacts/epics/epic-62.md` (the migration epic).
- **Infra repo (`~/infra/unitsync-aws-infra`):** `docs/guides/github-actions-oidc-and-environments.md`, `dump-staging-outputs.sh` (the source of `config/environments.ts`).

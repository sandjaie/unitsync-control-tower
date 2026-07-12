# Agent Git Workflow

This document is the required git and pull request workflow for every agent working in this repository.

## Branch Model

- `develop` is the integration branch. All feature, fix, chore, docs, test, refactor, and security PRs must target `develop`.
- `main` is the stable branch. Do not target `main` unless the user explicitly asks for a release, hotfix, or repository bootstrap change.
- Start all normal work from the latest `origin/develop`.
- Keep changes isolated to one purpose per branch and one purpose per PR.

## Branch Names

Use lowercase kebab-case after one of these prefixes:

- `feature/<short-description>` for user-visible functionality.
- `fix/<short-description>` for bug fixes.
- `chore/<short-description>` for tooling, dependencies, or maintenance.
- `docs/<short-description>` for documentation-only changes.
- `test/<short-description>` for tests or test infrastructure.
- `refactor/<short-description>` for behavior-preserving code movement.
- `security/<short-description>` for security hardening.
- `hotfix/<short-description>` only with explicit user approval.

Examples:

```bash
feature/deploy-status-summary
fix/flyway-timeout-result
chore/pre-commit-guardrails
docs/agent-git-workflow
```

## Starting Work

Use this sequence unless the user gives a different branch target:

```bash
git fetch origin
git switch develop
git pull --ff-only origin develop
git switch -c feature/<short-description>
```

Before editing:

- Run `git status --short`.
- If unrelated changes exist, do not stage or overwrite them.
- If unrelated changes block the task, stop and ask the user how to proceed.
- Read `AGENTS.md`, `docs/HANDOFF.md`, `docs/README.md`, this document, and the topic-specific docs for the area being changed.

## Commit Rules

- Stage only files that belong to the current task.
- Do not use `git add -A` in a mixed worktree.
- Do not commit generated `dist/`, local `.env*`, secrets, credentials, tokens, or cloud state.
- Use concise commit messages:

```text
type(scope): summary
```

Allowed common types (enforced by the commit-msg hook):

- `feature` (alias `feat` accepted)
- `fix`
- `chore`
- `docs`
- `test`
- `refactor`
- `security`
- `ci`
- `build`

Examples:

```text
chore(guardrails): add pre-commit lint gates
fix(deploy): preserve migrate timeout failure stage
docs(workflow): define develop PR process
```

## Local Sanity Gates

Two tiers — do not collapse them:

| Tier | When | Command | Purpose |
|------|------|---------|---------|
| Commit | Every commit (pre-commit hooks) | `npm run lint`, `npm run typecheck`, `npm test`, plus hygiene hooks | Fast feedback; keep hooks runnable so they are not skipped |
| Merge | Before opening a PR, after review fixes, and before merge | `npm run verify` then `pre-commit run --all-files` | Full local gate: backend/CLI lint + tests + typechecks + build + install smoke + web lint/typecheck/production build |
| GitHub CI | Every PR / push to develop|main | `npm run verify:ci` (+ secret scan) | Same as local verify **except** CLI install smoke (`verify:install`) — kept local-only to save Actions minutes |

```bash
npm run verify
pre-commit run --all-files
```

GitHub Actions runs `npm run verify:ci` (no `verify:install`). Local merge still requires
full `npm run verify`, including the install smoke.
`npm test` alone is **not** enough to take a PR out of draft or to merge. Agents must
record `npm run verify` (command + pass/fail) in the PR body's Local Verification section.
If a check cannot run, state the exact command, failure reason, and residual risk in the PR
body, and obtain an explicit user-approved exception before merge.

Do not run AWS-mutating commands as a sanity check. Read-only commands such as `uct doctor`, `uct status`, or `uct logs` are allowed only when they are relevant and credentials are already available.

## Pull Request Rules

- Push the branch to `origin`.
- Open the PR against `develop`.
- **Target 300-400 lines of diff per PR** (added+removed, excluding generated/lockfile churn and pure doc/spec files). This is a planning-time constraint, not a PR-time surprise: when writing an implementation plan or breaking a feature into tasks, size each task/PR to this budget up front rather than building the whole feature and discovering it's oversized at review time. A feature that needs more than one PR's worth of change should ship as a sequence of reviewable PRs (e.g. one per plan task, or grouped by natural seams — a new pure module + its tests, then its adoption in each call site) rather than one large PR. Exceptions: a single indivisible refactor/rename that would be worse split, or generated/vendored file churn — call these out explicitly in the PR body rather than silently exceeding the budget.
- Keep the PR draft until local sanity gates and required reviewer-agent passes are complete.
- Keep the PR description current after material changes.
- Rebase on `origin/develop` before final review when practical:

```bash
git fetch origin
git rebase origin/develop
```

Use a merge from `develop` only when rebasing would create unreasonable churn or the user explicitly prefers it. If you force-push after review, call it out in the PR.

## Required PR Review Agents

Every PR must run these review lanes before merge. Each lane must report `Pass` or `Fail`, list findings by severity, and call out any unresolved risk.

Each lane has a full, runnable definition in [`.agents/`](../.agents/README.md) — checklist, severity scale, output format, and how to invoke it with Codex or Claude Code. The summaries below are the contract; the `.agents/` files are the execution detail and must stay in agreement with this document.

### Review-and-Fix Loop

This loop is mandatory for every PR, regardless of which agent (Codex, Claude, or another) authored the change. It is stricter than the per-lane merge conditions below; where they differ, this loop governs.

1. Run every required lane against the PR's current HEAD: Code Reviewer, Security Reviewer, Test Auditor, Code Rot Auditor, and Deploy Safety Reviewer when its trigger paths changed.
2. Fix every finding from every lane report — at any severity — in the same PR. Do not defer findings to follow-up PRs or "later".
3. Only the user can waive a finding. A waiver must be quoted in the PR body, and any waived finding with residual risk must be recorded in `docs/GAP-REGISTER.md`.
4. After fixing, re-run every lane that reported findings, plus any lane whose trigger paths the fixes touched, against the new HEAD. Repeat until every lane reports `Pass` with zero unfixed, unwaived findings.
5. Keep the PR draft until the loop completes, and paste the final lane reports (or link to them) in the PR body. Do not take the PR out of draft or merge until `npm run verify` has passed on that same HEAD (see Local Sanity Gates).

Reviewer lanes stay read-only: the lane reports, the implementer fixes. Never let the same session act as both reviewer and fixer of the same findings without a fresh re-review afterwards.

### Code Reviewer

Focus:

- Correctness and regressions.
- Architecture boundaries.
- Type safety and API contracts.
- Error handling and edge cases.
- Missing or weak tests.

Merge condition: no unresolved blocker, high, or medium correctness findings unless the user explicitly accepts the risk and a gap is recorded.

### Security Reviewer

Focus:

- Secret handling and accidental credential exposure.
- AWS account/profile guardrails.
- IAM, network, and cloud mutation risks.
- Injection, command execution, path traversal, and unsafe parsing.
- Dependency or supply-chain risk introduced by the change.
- Database migration safety and forward-only rollback behavior.

Merge condition: no unresolved blocker or high security findings. Medium findings need either a fix, explicit user acceptance, or a tracked gap.

### Test Auditor

Focus:

- Whether changed behavior has meaningful tests.
- Whether test coverage matches blast radius.
- Whether manual verification is enough for the change type.
- Whether hooks, scripts, and CI gates exercise the new behavior.

Merge condition: either tests exist for risky behavior or the PR body explains why tests are not practical and lists the manual verification performed.

### Code Rot Auditor

Focus:

- Dead code, duplicate logic, and stale abstractions.
- Dependency drift and unused packages.
- Documentation drift.
- Config sprawl and one-off scripts that should become shared guardrails.
- New TODOs, skipped checks, or broad lint disables.

Merge condition: no unresolved rot that increases maintenance risk without a recorded follow-up.

### Deploy Safety Reviewer (conditional)

Required only when the diff touches deploy-critical paths: `backend/src/aws/`, `backend/src/build/`, `backend/src/control-tower.ts`, `backend/src/commands/deploy.ts`, `deploy-frontend.ts`, `rollback.ts`, `prune.ts`, `migration-safety.ts`, `build.ts`, `backend/src/config/environments.ts`, operation-launch API code under `web/`, `scripts/`, `.pre-commit-config.yaml`, or `docs/deploy-sequence.md`.

Focus:

- Immutable-digest deploys and the two opposite Docker build contexts.
- Migration preflight failing closed and the Flyway hard gate ordering.
- UCT-owned backend/Flyway task-definition rendering from committed environment facts.
- Secret-reference preflight before migration or service rollout.
- Circuit breaker, rollback detection, and smoke-failure revert to the captured revision.
- `assertAccount()`, profile pinning, and production remaining unreachable.

Merge condition: no unresolved blocker or high deploy-safety findings. Medium findings need a fix, explicit user acceptance, or a tracked gap. If no trigger path changed, the lane reports `Pass — lane not triggered`.

## PR Body Requirements

Every PR body must include:

- Summary of what changed.
- Why it changed.
- Base branch: `develop`.
- Change type: one of `feature`, `fix`, `chore`, `docs`, `test`, `refactor`, `security`, `ci`, or `build`.
- Local verification: `npm run verify` result on the final HEAD (required for merge), plus
  any other commands run. `npm test` alone is not sufficient.
- Reviewer-agent status for Code Reviewer, Security Reviewer, Test Auditor, and Code Rot Auditor — plus Deploy Safety Reviewer when its trigger paths changed.
- AWS impact: none, read-only, or mutating.
- Database migration impact: none, additive, or contract/destructive.
- Rollback notes.
- Known gaps or accepted risks.

## Merge Rules

- Merge only into `develop` for normal work.
- `npm run verify` must have passed on the PR's final HEAD (or carry an explicit
  user-approved exception quoted in the PR body). Pre-commit / `npm test` alone is not
  sufficient for merge.
- Required reviewer-agent lanes must pass or have explicit user-approved exceptions.
- Resolve review threads before merge.
- Prefer squash merge for PRs with noisy or iterative commits.
- Delete the remote branch after merge.

## Promotion to Main

Promotion from `develop` to `main` is a release action, not normal feature work.

Release PRs must:

- Target `main`.
- Come from `develop` or a release branch cut from `develop`.
- Include a summary of merged changes.
- Include final verification against `develop`.
- Be approved by the user or release owner.

Hotfix PRs to `main` require explicit user approval and must be back-merged or cherry-picked into `develop` immediately after release.

### Release Tagging (UCT-7)

- Before cutting a UnitSync application release, run
  `npm run verify:infra-contract` from this repo. Drift or missing infra outputs block
  release. If the agent cannot authenticate to AWS SSO, it must ask the operator to log
  in or paste a complete flat dump and validate it with `-- --input <file>`. The
  separate UnitSync release-workflow handoff must be implemented and verified before
  this becomes an automatic gate.

- On every promotion to `main`, tag the merge commit `v<version>` (e.g. `v0.1.1`). The version field only changes as part of cutting an actual release (bumped on the release branch before promotion) — never as a routine post-release bump on `develop` (see the `release-this` skill's Common Mistakes).
- Every release builds `npm run build` + `npm pack` and attaches the resulting `.tgz` to the GitHub Release as an asset. Consumers (including the future app-repo GitHub Actions wrapper) pin a build with:
  ```bash
  gh release download v<version> --repo sandjaie/unitsync-control-tower -p '*.tgz'
  npm install -g ./unitsync-control-tower-*.tgz
  ```
  Do NOT use `npm install -g github:sandjaie/unitsync-control-tower#v<version>` — confirmed (2026-07-06) that this re-resolves the full ~300-file dependency tree from scratch on every install and reliably hits a race in npm's own git-dependency extraction for a tree this size (non-deterministic `ENOENT`/"corrupted tarball" failures, or `prepare` failing outright since `node_modules` isn't populated yet when it runs). A packed `.tgz` installs from one pre-resolved archive — same mechanism as a registry install — and does not have this problem. `uct --version` reports what is running either way.
- CI credential seam: `uct` resolves AWS credentials ONLY via `fromIni` on the env's named profile. A CI wrapper with OIDC credentials must materialize that profile in shared config before invoking `uct` (e.g. `aws configure set profile.unitsync-staging-admin.credential_process ...` or writing the profile file) — do NOT weaken `makeClients` to accept ambient env credentials.

## Agent Handoff

When handing work back, include:

- Branch name.
- PR URL, if created.
- Commit hash, if committed.
- Checks run.
- Reviewer-agent results, if any.
- Files intentionally left unstaged or out of scope.
- Any gaps recorded in `docs/GAP-REGISTER.md`.

# AGENTS.md

## Read First

Follow this order before changing behavior:

1. `AGENTS.md`
2. `docs/HANDOFF.md`
3. `docs/README.md`
4. `docs/agent-workflow.md`
5. `docs/deploy-sequence.md`
6. `docs/GAP-REGISTER.md`

Reviewer-agent lane definitions live in `.agents/`; read `.agents/README.md` when asked to
review a PR or run a review lane. Before any PR merges, every required lane must run and
every finding must be fixed in that same PR (or explicitly waived by the user), per the
Review-and-Fix Loop in `docs/agent-workflow.md`.

This repository is the UnitSync Control Tower: a full-stack local operator console for building, deploying, and operating UnitSync on AWS. The primary interface is the Next.js app in `web/`; the fallback `uct` CLI lives in `cli/`; shared control-plane behavior lives in `backend/`. It is not the UnitSync app repo and not the Terraform/Terragrunt infra repo.

## Current Documentation

Use the `ctx7` CLI to fetch current documentation whenever a task asks about a library, framework, SDK, API, CLI tool, or cloud service. This includes API syntax, configuration, version migration, library-specific debugging, setup instructions, and CLI usage.

Do not use Context7 for ordinary refactors, scripts written from scratch, business logic debugging, code review, or general programming concepts.

Workflow:

1. Resolve the library: `npx ctx7@latest library <name> "<user's question>"`
2. Pick the best `/org/project` match by exact name, relevance, snippet count, source reputation, and benchmark score.
3. Fetch docs: `npx ctx7@latest docs <libraryId> "<user's question>"`
4. Answer or implement using the fetched docs.

Use the user's full question as the query, omit secrets from queries, and do not run more than three Context7 commands for one question. Run Context7 outside Codex's default sandbox. If a command fails with quota errors, tell the user and suggest `npx ctx7@latest login` or `CONTEXT7_API_KEY`.

## Required Agent Skills

- For library, framework, SDK, API, CLI, or cloud-service work, use the documentation lookup workflow above before answering or changing code.
- For branch, commit, PR, and handoff behavior, follow `docs/agent-workflow.md`.
- For GitHub PR feedback or failing CI, inspect the actual PR/check/log context first; do not infer failures from filenames or stale local state.
- For code review requests, run the lane definitions in `.agents/` (see `.agents/README.md`); lead with bugs, regressions, risks, and missing tests, with file/line references where possible.
- For AWS behavior, prefer typed SDK/API documentation and this repo's AWS wrappers over AWS CLI text parsing.
- Control Tower console frontend work belongs in `web/`. UnitSync product frontend source still belongs in the app repo. CAC + Platform delivery is live on staging (build → S3 → CloudFront); docs-site and production remain unprovisioned.

## Commands

**Every commit** (also enforced by pre-commit): lint, typecheck, and `npm test`. Keep this
tier fast — do not move the full web production build into pre-commit.

**Before opening a PR, after review fixes, and before merge**, run the full gate:

```bash
npm run verify
pre-commit run --all-files
```

`npm run verify` is the merge-blocking local check: backend/CLI lint, tests, typechecks,
build/install smoke test, and web lint/typecheck/production build. Record its result in the
PR body. `npm test` alone is not enough to merge. GitHub CI runs `npm run verify:ci` instead
(same gate without the CLI install smoke) to save Actions minutes.

Individual pieces when debugging:

```bash
npm run lint
npm test
npm run typecheck
npm run build
npm run web:verify
```

Before a UnitSync application release, run `npm run verify:infra-contract`. It compares
the live `unitsync-aws-infra` flat staging outputs with `backend/src/config/environments.ts`.
When AWS SSO is unavailable, pass an operator-provided dump with
`npm run verify:infra-contract -- --input <file>`.

Always typecheck through the npm scripts above, never `tsc` or `npx tsc` directly. TypeScript 7 (the Go compiler) ships no compiler API, so `typescript` is aliased to the `@typescript/typescript6` shim that `typescript-eslint` needs, and bare `tsc` resolves to that TS6 shim. The real TS7 compiler lives at `node_modules/typescript-7/bin/tsc`, which is what `build`/`typecheck`/`test:typecheck` invoke.

## Pre-Commit Hooks

The repo uses local pre-commit hooks in `.pre-commit-config.yaml` and `scripts/pre-commit/`.

Install them with:

```bash
pre-commit install
```

The hooks intentionally avoid AWS calls, Docker pushes, app-repo builds, and any command that mutates cloud resources. They check text file hygiene, credential-like files, credential literals, required source headers (including `Consumers:` truth against real importers), package-lock consistency, generated `dist/` commits, ESLint, TypeScript correctness, the unit-test suite, and (at the commit-msg stage) commit-message format.

## Agent Guardrails

- Never print, persist, or commit secret values. Use placeholders in docs and environment examples.
- Do not add `.env`, `.env.*`, key, certificate, or token files to the repo.
- Do not run mutating AWS operations unless the user explicitly asks for that action. Read-only orientation commands are fine when needed.
- The only live environment today is `staging`. `production` intentionally fails until Epic 62 Phase E.
- The staging AWS profile is `unitsync-staging-admin`, account `928747699841`, region `ap-south-1`. The tool's `assertAccount()` guard must stay in front of mutations.
- Resource names belong only in `backend/src/config/environments.ts`; do not scatter AWS names through commands, web code, or docs as new source of truth.
- Database migrations are forward-only. If Flyway succeeds and app rollout fails, do not suggest a DB rollback; roll forward with a compatible fix.
- Frontend deploy is gated per env by `frontends.deployEnabled` and per app by whether it is provisioned in `frontends.apps`. Staging is enabled with CAC + Platform provisioned; docs-site and production are not. Do not deploy an app the config does not provision.
- If you find a gap and do not fix it in the same change, record it in `docs/GAP-REGISTER.md` with evidence and a corrective seed.

## Code Conventions

- Keep source file headers with `File:`, `Purpose:`, `Consumers:`, and `Feature:`.
- This is strict TypeScript, ESM, and `NodeNext`; use `.js` suffixes in relative imports.
- Keep AWS SDK access in `backend/src/aws/` wrappers. Backend command modules orchestrate behavior and should not parse AWS CLI text.
- Keep CLI-only prompts and terminal display details in `cli/src/`; keep browser presentation in `web/src/`. Neither interface should duplicate backend operations.
- Build/deploy code must use immutable image digests, not mutable tags, when mutating ECS revisions.
- Do not introduce hidden production behavior or fallback to default AWS credentials.

## Repository Boundaries

- Never modify another repository unless the user explicitly authorizes changes to that
  repository in the current request. Do not create worktrees, branches, stashes, commits,
  or pull requests in the UnitSync app or AWS infra repositories by inference. For required
  cross-repo work, provide a complete inline handoff that the user can pass to another agent.
- The app repo defaults to `~/dev/unitsync` and can be overridden by `--repo` or `UNITSYNC_REPO` (builds that local path as-is, no fetch).
- `--ref develop|latest|<tag>|<branch>|<sha>` builds instead from a managed read-only clone of unitsync-core, fetched via `UNITSYNC_READ_TOKEN`; mutually exclusive with `--repo`/`UNITSYNC_REPO`.
- The future GitHub Actions deploy wrapper belongs in the app repo, not here.
- Terraform/Terragrunt changes belong in the infra repo, not here.

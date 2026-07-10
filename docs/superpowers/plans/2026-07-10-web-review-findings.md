# Web Review Findings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix Code Reviewer, Code Rot, and Test Auditor Fail findings for `web/` (stuck runs, missing tests, dead `/api/builds`, shell/docs drift, stage UI).

**Architecture:** Harden `operation-runs` (heartbeat TTL + exclusive lock + abandon), extract API validators for unit tests, delete dead builds route, drive shell chrome from `environments.ts` + root package version, make deploy stage inference monotonic and share stage labels with audit-view.

**Tech Stack:** Next.js App Router (`web/`), Node test runner (`tests/`), existing `ControlTowerBackend` facade.

**Status:** Completed on `fix/web-review-findings` (2026-07-10). Follow-up review fixes applied the same day (heartbeat timer, lock held until execute settles, typed abandon confirm). Uncommitted until commit/PR.

## Global Constraints

- Read/write only this repo; no AWS mutations.
- Resource/region facts from `backend/src/config/environments.ts` only.
- Web tests live in root `tests/*.test.ts` (current pattern).
- Keep PR focused on review findings; no drive-by refactors.

---

### Task 1: operation-runs lock, heartbeat, abandon, log, tests

- [x] Write `tests/operation-runs.test.ts` (failing): confirmation, single-flight, dead-PID, stale heartbeat, abandon, invalid log id, full log for review
- [x] Implement lock + heartbeat + abandon + full log in `web/src/lib/operation-runs.ts` (logic in `operation-run-manager.ts`)
- [x] Wire abandon + full review log in operations API routes
- [x] Green tests

### Task 2: API validators + tests

- [x] Extract validators to `web/src/lib/operation-request.ts`
- [x] Write `tests/operation-request.test.ts`
- [x] Require `buildVersion` when `allowContractMigrations` for deploy/migrate
- [x] Green tests

### Task 3: Dead route, shell chrome, stages, client poll, docs

- [x] Delete `web/src/app/api/builds/`
- [x] Pass region/version into `AppShell` from server layout
- [x] Fix monotonic `deploymentStages` + shared stage labels; update tests
- [x] Harden `use-operations` poll errors; gate contract relaunch on `buildVersion`
- [x] Update `docs/README.md` module map + routes
- [x] `npm test`, `npm run web:verify`

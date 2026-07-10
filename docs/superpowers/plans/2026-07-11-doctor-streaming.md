# Doctor Streaming Preflight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stream Doctor preflight checks to `/health` via NDJSON so the UI paints immediately and fills in as checks finish, with credentials-first short-circuit then parallel remaining checks.

**Architecture:** Refactor `backend/src/commands/doctor.ts` into catalog + runners + `streamDoctorChecks` async generator; `fetchDoctorReport` collects the same events for CLI. Web exposes `GET /api/doctor` as NDJSON; `/health` becomes a client checklist that reads the stream.

**Tech Stack:** Node/TypeScript backend, Next.js App Router (`web/`), Node test runner (`tests/`), existing AWS wrappers.

## Global Constraints

- Credentials first; on failure emit that check + `done` and stop (no follow-on checks).
- Remaining checks run in parallel after credentials succeed.
- Transport: single same-origin `GET /api/doctor` with `application/x-ndjson`.
- Check `name` strings stay stable for CLI `--json` and operators.
- CLI still returns one `DoctorReport` object (collector over the stream).
- No caching, no new auth, no AWS mutations, no probe-timeout changes.
- Spec: `docs/superpowers/specs/2026-07-11-doctor-streaming-design.md`.

## File map

| File | Responsibility |
|------|----------------|
| `backend/src/commands/doctor.ts` | Catalog, runners, `streamDoctorChecks`, `fetchDoctorReport` |
| `tests/doctor-stream.test.ts` | Short-circuit, parallel remaining, report aggregation |
| `web/src/app/api/doctor/route.ts` | NDJSON stream route |
| `web/src/components/doctor-checklist.tsx` | Client UI: pending → ok/fail/skipped |
| `web/src/app/health/page.tsx` | Thin shell + checklist (no blocking `loadDoctor`) |
| `web/src/lib/control-tower.ts` | Drop or keep `loadDoctor` unused; prefer remove if unused |
| `docs/README.md` | Document `/api/doctor` |

---

### Task 1: Backend stream + report collector (TDD)

**Files:**
- Modify: `backend/src/commands/doctor.ts`
- Create: `tests/doctor-stream.test.ts`
- Touch: `tests/cli-features.test.ts` only if doctor JSON expectations break

**Interfaces:**
- Produces: `DOCTOR_CHECK_NAMES`, `streamDoctorChecks(clients, env, deps?)`, `fetchDoctorReport(...)` unchanged signature
- Event: `{ type: 'check', name, ok, detail } | { type: 'done', ok, env }`

- [x] **Step 1:** Write failing tests for credentials short-circuit and successful aggregation
- [x] **Step 2:** Run `node --import tsx --test tests/doctor-stream.test.ts` → fail
- [x] **Step 3:** Refactor doctor into runners + `streamDoctorChecks` + collector `fetchDoctorReport`
- [x] **Step 4:** Tests green; existing CLI doctor tests still pass
- [x] **Step 5:** Commit

### Task 2: NDJSON API route

**Files:**
- Create: `web/src/app/api/doctor/route.ts`
- Modify: `docs/README.md` (routes table)

**Interfaces:**
- Consumes: `streamDoctorChecks` via `dist/backend`
- Produces: `GET` → `ReadableStream` of NDJSON lines; respects `request.signal`

- [x] **Step 1:** Implement route writing one JSON line per event
- [x] **Step 2:** `npm run web:verify` (or typecheck) passes
- [x] **Step 3:** Commit

### Task 3: Streaming Doctor UI

**Files:**
- Create: `web/src/components/doctor-checklist.tsx`
- Modify: `web/src/app/health/page.tsx`
- Modify: `web/src/lib/control-tower.ts` (remove unused `loadDoctor` if nothing else calls it)

**Interfaces:**
- Consumes: `GET /api/doctor` NDJSON; catalog names from a shared export or duplicated pending list matching backend names
- Produces: progressive checklist UI

- [x] **Step 1:** Client checklist with pending rows, stream reader, skipped-after-credentials
- [x] **Step 2:** Wire `/health` to checklist; Refresh aborts/restarts stream
- [x] **Step 3:** `npm test` + `npm run web:verify`
- [x] **Step 4:** Commit

### Task 4: PR

- [ ] Push `feature/doctor-streaming`, open PR vs `develop` with test plan and link to design spec

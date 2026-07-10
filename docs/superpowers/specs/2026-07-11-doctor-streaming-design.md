# Doctor streaming preflight — design

**Date:** 2026-07-11
**Status:** Draft for review
**Branch target:** `feature/doctor-streaming` → `develop`

## Problem

The web `/health` (Doctor) page is `force-dynamic` and awaits a full
`fetchDoctorReport()` before HTML is sent. That report runs AWS and HTTP
checks **sequentially**, so a typical staging load takes ~8–9s with no
intermediate UI. Operators see a blank wait, then the whole checklist at once.

## Goals

- First paint shows the checklist immediately (pending rows).
- Results appear as each check finishes.
- Wall-clock time improves by running post-credential checks in parallel.
- One shared backend implementation for CLI and web (same check names/details).
- Credentials/account failure short-circuits: no noisy follow-on failures.

## Non-goals

- Caching or background polling of doctor results.
- Changing probe timeouts, check definitions, or AWS mutation behavior.
- Adding auth beyond the existing localhost / same-origin console model.
- Streaming inside the CLI TTY (CLI still waits for the full report object).

## Decisions

| Topic | Choice | Rationale |
|-------|--------|-----------|
| Scheduling | Credentials first, then remaining checks in parallel | Account guard before fan-out; faster wall clock |
| Transport | Single `GET /api/doctor` NDJSON stream | One connection; fits App Router `ReadableStream` |
| On credentials fail | Emit failed check + `done`, stop | Quieter UX; avoids cascading IAM/network noise |
| CLI | Keep `fetchDoctorReport()` returning a full `DoctorReport` | Built by collecting the same runners; gains short-circuit + parallel remaining |

## Architecture

```text
browser /health (client)
  → GET /api/doctor (same-origin)
  → streamDoctorChecks(clients, env)
       1. run credentials
       2. if !ok → yield check + done; return
       3. Promise.allSettled / racing emitters for remaining runners
       4. yield each DoctorCheck as NDJSON line
       5. yield done { ok, env }
  → UI updates row state pending → ok|fail

CLI uct doctor
  → fetchDoctorReport()  // collector over the same runners
  → existing note/json rendering
```

### Backend (`backend/src/commands/doctor.ts`)

Refactor into:

1. **Stable check catalog** — ordered ids/labels the UI can render as pending
   before the stream starts (e.g. `credentials`, `ecr`, `service`,
   `circuit-breaker`, `alb-healthcheck`, `rds`, `secret`, `log-group`,
   `http:healthz`, `http:readyz`). Note: `service` and `circuit-breaker` both
   come from one ECS call today; keep emitting two checks from that runner.
2. **Per-runner functions** — each returns `DoctorCheck | DoctorCheck[]`.
3. **`streamDoctorChecks`** — async generator (or callback) yielding checks,
   then a terminal done event.
4. **`fetchDoctorReport`** — consumes the stream/collector into today’s
   `DoctorReport` shape for CLI and any non-streaming caller.

Injectable `smokeFn` (and other test seams) remain.

### Web

| Piece | Responsibility |
|-------|----------------|
| `GET /api/doctor` | Node runtime; `Content-Type: application/x-ndjson`; write one JSON object per line |
| `/health` page | Server shell optional; client component owns checklist + `fetch` reader |
| Refresh | Abort prior stream (if any) and start a new `GET /api/doctor` |

**Wire format (one JSON object per line):**

```json
{"type":"check","name":"credentials","ok":true,"detail":"account … via …"}
{"type":"check","name":"ecr","ok":true,"detail":"authorization token obtained"}
{"type":"done","ok":true,"env":"staging"}
```

Unknown `type` values must be ignored by the client for forward compatibility.

### UI behavior

- On mount (and Refresh): show all catalog rows as `pending`.
- On each `check` event: set that row’s `ok` / `detail`.
- On credentials failure + `done`: leave remaining rows as `skipped` (not pending forever).
- Progress = completed / total (skipped count as completed for the bar, or show “Stopped after credentials”).
- Surface stream/network errors in the existing Alert pattern (SSO hint + profile).

## Compatibility

- CLI `--json` output remains a single `DoctorReport` object (not a stream).
- Check `name` strings stay stable so operators/scripts are not broken.
- `loadDoctor()` either goes away for the page or becomes unused; prefer the
  stream path only on `/health` to avoid a double full-report fetch.

## Testing

- Unit: credentials failure yields only credentials + done (no other checks).
- Unit: after successful credentials, remaining runners are invoked (mock parallel).
- Unit: `fetchDoctorReport` aggregates the same events into `ok` / `checks`.
- Optional: NDJSON parse helper for the client reader.

## Risks

- Parallel AWS calls may hit soft rate limits; acceptable for a local operator tool.
- Mid-stream client disconnect: server should abort work when the request signal aborts.
- Ordering of parallel results is nondeterministic; UI keys by `name`, not arrival order.

## Success criteria

- `/health` first paint does not wait for the full report.
- Credentials failure ends the stream quickly with a clear failed row.
- CLI doctor still works with the same check names; wall clock should not regress
  (expect improvement from parallelism).

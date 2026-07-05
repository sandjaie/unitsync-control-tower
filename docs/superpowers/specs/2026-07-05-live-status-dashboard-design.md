# Live Status Dashboard (TUI Phase 1)

Date: 2026-07-05
Status: Approved

Phase 1 of the three-phase Ink TUI roadmap — see `docs/TUI-ROADMAP.md` for
Phases 2 (deploy progress bars) and 3 (arrow-key list navigation).

## Problem

`uct status` prints one snapshot and exits. Watching a rollout converge, or
keeping an eye on the service while doing anything else, means re-running the
command by hand. There is no live view, and nothing draws the operator's eye
to what actually *changed* between two looks.

## Goals

- Selecting **Status** in the interactive menu opens a live, auto-refreshing
  dashboard that takes over the terminal. **Esc**/**q** returns to the menu;
  **Ctrl+C** exits `uct` entirely, as everywhere else.
- Fields that changed since the previous poll flash briefly, so a mid-rollout
  change is impossible to miss.
- A rolling event log narrates observed transitions ("rollout →
  IN_PROGRESS", "new task RUNNING/HEALTHY") — the story, not just a diff.
- When a rollout is actively in progress, the dashboard auto-expands into a
  deploy-aware layout with a stage tracker (register → roll → verify →
  smoke → prune).
- No flags to remember: the live view is the interactive-menu behavior.

## Non-goals

- Command-mode `uct status` and `uct status --json` are UNCHANGED: one-shot
  snapshot, exit immediately. No `--watch` flag. Scripts and CI keep today's
  exact behavior.
- No changes to `deploy.ts` or any deploy-critical write path. The dashboard
  is read-only end to end.
- The clack action menu stays clack (it already has arrow-key navigation).
  Only the Status screen becomes Ink. Whole-wizard conversion is not a goal
  of any phase.
- No per-stage event emission from deploy — that is Phase 2's job (see
  `docs/TUI-ROADMAP.md`). Phase 1 infers stage from polled AWS state only.

## Locked decisions

| Decision | Choice |
|---|---|
| Trigger | Interactive menu → Status always opens the live view |
| Command mode | Unchanged one-shot (`status`, `status --json`) |
| Poll interval | 7 seconds |
| Change highlight | Flash changed fields ~1.5 s, then settle |
| Event log | Rolling, last ~8 observed transitions with timestamps |
| Deploy-aware view | Auto-expands when rollout ≠ COMPLETED; stage tracker |
| Stage data source | Phase 1: inference from AWS state. Phase 2 upgrades to a stage-event file with inference as fallback |
| Exit keys | Esc or q → back to menu; Ctrl+C → exit uct |

## Design

### Data layer (extraction, no new fetch logic)

The five reads `showStatus` already performs — `serviceStatus`,
`runningTasks`, `rdsStatus`, `smoke`, `liveImageTag` — move behind one shared
function:

```ts
// src/commands/status.ts
export interface StatusSnapshot {
  service: ServiceStatus;
  tasks: TaskStatus[];
  rds: { status: string; endpoint: string | undefined };
  health: SmokeResult;
  image: { tag: string; sha: string } | null;
  fetchedAt: string; // ISO timestamp
}
export async function fetchStatusSnapshot(clients, env, deps?): Promise<StatusSnapshot>
```

`showStatus` (one-shot + `--json`) and the dashboard both consume it — the
two views can never drift.

### Logic layer (pure, fully unit-testable)

`src/ui/dashboard/snapshot-diff.ts` — pure functions, no Ink, no AWS, no
timers:

- `diffSnapshots(prev, next): ChangedFields` — which fields changed, and in
  which direction (healthy-direction change vs. identity change), driving
  flash color (green vs. blue).
- `deriveEvents(prev, next, at): DashboardEvent[]` — event-log entries from
  observed transitions (rollout state changes, task appear/disappear/health
  changes, task-def revision changes, image changes, http status flips).
- `inferRolloutStage(prev, next): StageTrackerState` — maps observed AWS
  transitions onto the register/roll/verify/smoke/prune tracker: a new
  task-def revision on the service = register happened; rollout
  `IN_PROGRESS` = rolling; rollout `COMPLETED` after being in progress =
  verified; smoke comes from the dashboard's own probes; prune is shown as
  indeterminate in Phase 1 (not inferable read-only).
- The stage tracker component takes `StageTrackerState` as an INPUT — Phase
  2 swaps in event-file-sourced state without rewriting the component.

This module carries all the tests (see Testing).

### Render layer (thin)

- `src/ui/dashboard/Dashboard.tsx` — the Ink component. Owns: the 7 s poll
  timer, current + previous snapshot state, flash timers (~1.5 s), the
  rolling event list, "updated Xs ago · next in Ys" line, and the
  auto-expand between normal and deploy-aware layouts.
- `src/ui/dashboard/run.ts` — `runDashboard(clients, env)`: mounts the Ink
  app, resolves when the user presses Esc/q (unmount, return to menu);
  Ctrl+C exits the process like everywhere else in uct.
- `src/index.ts` interactive path: `case 'status'` → command mode keeps
  `showStatus(...)`; interactive mode calls `runDashboard(...)`.
  (Implementation note: runDashboard lives in Dashboard.tsx rather than a separate run.ts — one JSX file.)

clack and Ink never render concurrently: the clack prompt completes before
the Ink app mounts, and the Ink app fully unmounts before the menu loop
redraws.

### Resilience

- A failed poll NEVER crashes the dashboard: keep the last good snapshot on
  screen, show `⚠ poll failed — retrying`, try again next tick (same
  best-effort philosophy as `liveImageTag`).
- All AWS access is read-only describes/lists plus the existing HTTP smoke
  probes. `assertAccount()` has already run before the menu loop, unchanged.

### Dependencies & build

- New runtime deps: `ink` (v7) + `react` (v19 peer) — v5/v18 at design time; v7/v19 was current at implementation. Repo is already
  ESM/NodeNext — compatible.
- `tsconfig.json` gains `"jsx": "react-jsx"` so `Dashboard.tsx` compiles
  through the existing `tsc` build; no bundler, no other toolchain change.

## Testing

- All of `snapshot-diff.ts` (diffing, event derivation, stage inference,
  flash-direction classification) tested as pure functions with synthetic
  snapshots — including full rollout sequences (settled → register → roll →
  converge) asserting the emitted event log and tracker states.
- The UCT-12 lesson applies: never render Ink/ANSI inside the node test
  runner. The render layer gets manual TTY verification (real terminal),
  the same precedent as the clack wizard prompts.
- Existing command-mode `status`/`--json` tests must remain green and
  unchanged in behavior.

## Docs to update

- `docs/HOW-TO-USE.md` — the interactive cockpit section: Status is a live
  view, Esc/q to leave; command mode unchanged.
- `README.md` — one line in the usage section.
- `docs/README.md` — module map entry for `src/ui/dashboard/`.
- `docs/TUI-ROADMAP.md` — mark Phase 1 shipped when it lands.

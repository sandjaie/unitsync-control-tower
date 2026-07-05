# Live Deploy View (TUI Phase 2)

Date: 2026-07-05
Status: Approved

Phase 2 of the three-phase Ink TUI roadmap — see `docs/TUI-ROADMAP.md`.
Builds on Phase 1 (live status dashboard, shipped) and reuses its
pure-logic / thin-render discipline.

## Problem

`uct deploy` reports through a sequence of independent clack spinners — one
per stage (migrate, register, roll, smoke), each starting and stopping in
isolation. You cannot see the whole sequence at once, the rich roll-stage
detail (ECS progress + backend log tail) is crammed into a single spinner
line, and a failure scrolls the earlier stages away. The operator watching
a live production-shaped rollout has no cohesive picture of where the deploy
is and what happened.

## Goals

- Running `uct deploy` (or migrate) interactively shows ONE persistent Ink
  panel spanning the whole deploy sequence:
  `build → migrate → register → roll → verify → smoke → prune`, each stage a
  row with live state (pending / active / done / failed).
- The border color is an at-a-glance beacon: amber while deploying, green on
  success, red on failure — the same tone vocabulary as Phase 1.
- The `roll` stage expands a live sub-pane streaming the same ECS rollout
  summary + backend CloudWatch tail the current spinner shows, but stable
  and in place. `build` output (buildx, chatty) is captured-and-collapsed
  the same way: last few lines live, folds to ✓ on success.
- On failure, the failing stage turns red in place, a prominent failure
  block explains what happened, and — critically — the forward-only
  **Migration Safety** notice renders as its own framed sub-panel and is
  GUARANTEED to persist in scrollback after the view unmounts.
- **Esc** returns to the previous menu from any TUI screen. During a live
  deploy, Esc detaches the local view (the deploy continues on ECS) and
  prints a clear "detached — deploy continues on ECS" line.

## Non-goals

- **Command-mode / `--ci` / non-TTY behavior is preserved.** `uct deploy
  --ci`, piped/redirected output, and any non-TTY context use a plain
  reporter (`clackReporter`) that emits today's clack spinner/log/note
  lines. Scripts and the future CI wrapper are sacred: no gate, no
  `DeployResult`, and no safety-notice text changes. ONE intentional,
  reviewed exception to strict byte-for-byte: the `verify` stage — silent on
  develop, a gap between roll and smoke — now emits a progress line
  (`Verifying rollout settled` / `Settled on …`) like every other stage, so
  the sequence is complete in `--ci` logs too. Failure text is identical
  (rendered via the stage's spinner-stop instead of `p.log.error`); no
  information is lost. This is an additive improvement, not a contract
  break, and is called out in the PR.
- No change to `deployBackend`/`migrateOnly` deploy LOGIC: every gate
  (in-flight guard, Flyway hard gate, digest checks, pre-deploy-live
  capture, breaker-rollback detection, rollout-timeout arbiter, smoke revert
  to the captured revision, post-success prune), the six-member
  `DeployFailedStage` union, and the returned `DeployResult` shape stay
  exactly as they are. Only the "how do I report progress" calls change.
- No stage-event FILE (the Phase 1 dashboard's cross-process consumption).
  The reporter interface is designed so a file-writing reporter COULD be
  added later without touching `deployBackend`, but it is out of scope here
  (YAGNI — the chosen Phase 2 goal is the in-terminal view).
- Ctrl+C is not redefined. It remains the OS interrupt that ends the local
  process; wording makes clear it ends the local watch, not the ECS
  rollout.

## Locked decisions

| Decision | Choice |
|---|---|
| Primary deliverable | Live in-terminal Ink deploy view (event file is a possible later bonus) |
| UI separation | `deployBackend` emits typed stage events to an injected `DeployReporter`; logic untouched |
| When Ink renders | Interactive TTY only; `--ci`, piped, non-TTY use the plain (today's-clack) reporter |
| Failure display | Freeze panel, failing stage red in place, expanded failure + safety-notice block, persisted to scrollback on unmount |
| Roll detail | Dedicated live sub-pane: ECS progress + backend log tail (same data as today's spinner) |
| Build stage | Included as the first stage; buildx output captured-and-collapsed like the roll pane |
| Esc | Back to the previous menu from every TUI screen; mid-deploy it detaches (deploy runs on) |
| q | NOT a per-screen key; quitting `uct` is ONLY the top-level menu's Quit option |
| Ctrl+C | OS interrupt (ends local process/watch, never the ECS rollout) |
| Phase 1 consistency | Align the status dashboard to the same keys: Esc = back, drop `q` and the Ctrl+C-"quit" handler (small in-scope fix) |
| Help bar | Every Ink screen shows a shared bottom help bar declaring its OWN active keys (`[Esc] Back` etc.); only keys that do something on that screen appear; a single shared component is the source of truth so navigation stays consistent across the TUI |
| Help bar scope | Ink screens only (Status, Deploy, future Phase 3 picker); the clack top-level menu keeps its native `↑↓`/Enter hints. Ctrl+C is NOT shown (OS interrupt, not an app navigation key) |

## Design

### The reporter seam (the one change to deploy.ts)

`deployBackend`, `migrateOnly`, and their helpers stop calling
`p.spinner()`/`p.log`/`p.note` inline. They receive a `DeployReporter`
(added to the existing `DeployDeps`) and emit typed events at each stage
boundary:

```ts
export type DeployStage =
  | 'build' | 'migrate' | 'register' | 'roll' | 'verify' | 'smoke' | 'prune';

export interface DeployReporter {
  stageStart(stage: DeployStage, label: string): void;
  stageProgress(stage: DeployStage, detail: string): void;   // spinner-message equivalent
  stageDetail(stage: DeployStage, lines: readonly string[]): void; // roll/build sub-pane content
  stageDone(stage: DeployStage, summary: string): void;
  stageFailed(stage: DeployStage, message: string): void;
  note(kind: 'migration-safety' | 'info' | 'warn', lines: readonly string[]): void;
}
```

Note: `build` events are emitted by the build step (in `index.ts` /
`commands/build.ts`, which runs before `deployBackend`), NOT by
`deployBackend`. The reporter is threaded through both so the panel spans
build+deploy as one sequence.

The existing `createRolloutReporter`/`formatRolloutProgress` logic (which
does the ECS-progress formatting AND the CloudWatch log tail — both real
I/O) STAYS in `deploy.ts`. It is not pure and does not move into the
reducer. It is re-pointed to call `reporter.stageDetail('roll', lines)`
instead of `spinner.message(...)`, so the same live data now flows to
whichever reporter is active. `build`'s captured-and-collapsed output
likewise reaches the reporter via `stageDetail('build', lines)` from the
build step.

### Two reporters (the safety boundary)

- **`clackReporter`** — reproduces today's output EXACTLY: `stageStart` →
  `p.spinner().start`, `stageProgress`/`stageDetail` → `spinner.message`,
  `stageDone` → `spinner.stop(summary)`, `stageFailed` →
  `spinner.stop(msg, 1)`, `note('migration-safety', …)` → the existing
  `p.note(..., 'Migration Safety')`. This is the DEFAULT and the only
  reporter used for `--ci`/non-TTY. A test pins its output against the
  current lines so "unchanged" is verifiable, not asserted.
- **`inkDeployReporter`** — feeds a pure reducer that an Ink component
  renders (below). Used only for interactive + TTY.

Selection lives in `index.ts` (it already knows `commandMode` and can check
`process.stdout.isTTY`), mirroring the Phase 1 status-vs-dashboard split.

### Pure logic (tested)

`src/ui/deploy-view/deploy-state.ts` — a pure reducer with NO Ink, AWS, or
timers:

```ts
export type StagePhase = 'pending' | 'active' | 'done' | 'failed';
export interface DeployViewState {
  readonly stages: ReadonlyArray<{ stage: DeployStage; label: string; phase: StagePhase; summary?: string }>;
  readonly activeDetail: readonly string[];   // roll/build sub-pane (bounded)
  readonly failure: { stage: DeployStage; message: string } | null;
  readonly notes: ReadonlyArray<{ kind: 'migration-safety' | 'info' | 'warn'; lines: readonly string[] }>;
  readonly done: boolean;
  readonly ok: boolean | null;                // null until terminal
}
export const INITIAL_DEPLOY_STATE: DeployViewState;
export function reduceDeployEvent(state: DeployViewState, event: DeployEvent): DeployViewState;
export function panelTone(state: DeployViewState): 'good' | 'deploying' | 'alarm';
```

`DeployEvent` is the union of the reporter's method calls as data. All
sequencing, phase transitions, detail-buffer bounding, failure capture, and
tone are decided HERE and unit-tested. This mirrors Phase 1's
`snapshot-diff.ts`.

### Render layer (thin, manually verified)

- `src/ui/deploy-view/DeployView.tsx` — the Ink component over
  `DeployViewState`: the stage row, the active sub-pane, the failure block,
  the framed Migration-Safety notice, the state-reactive border, and the
  shared `<HelpBar hints={[HINT.back]} />` at the bottom. It renders
  persisted notes via Ink `<Static>` (or a final plain print on unmount) so
  the safety notice survives in scrollback.
- `src/ui/deploy-view/run.ts` — `runDeployView(deploy: (r: DeployReporter)
  => Promise<DeployResult>): Promise<DeployResult>`: mounts the Ink app,
  wires an `inkDeployReporter` into the provided `deploy` closure, resolves
  with the real `DeployResult` when the deploy finishes OR when Esc detaches
  (in the detach case the deploy promise keeps running; its result is still
  awaited/recorded for the audit log per today's flow).

The Ink render itself is never imported by a test (UCT-12); the reducer and
the clack reporter carry the coverage.

### Esc / detach semantics

- Esc unmounts the Ink view and returns control to the menu loop.
- If the deploy is still in flight, the underlying deploy promise is NOT
  cancelled — it cannot be (ECS is already rolling). Concretely:
  `runDeployView` resolves to `{ detached: true, deploy: Promise<DeployResult> }`
  when Esc is pressed before the deploy settles, versus
  `{ detached: false, result: DeployResult }` on normal completion. On
  detach, `index.ts` prints "detached — deploy continues on ECS", returns to
  the menu immediately, and attaches a `.then(recordAudit)` (with the same
  try/catch the current inline flow uses) to the still-running `deploy`
  promise so its `DeployResult` reaches the audit log exactly as today —
  the audit record is never dropped by a detach. Running `uct logs`/`uct
  status` from the menu shows the same rollout from their angle.
- q is not bound on this screen. Ctrl+C behaves as the OS interrupt.

### Shared help bar (navigation consistency)

A small shared subsystem makes controls transparent AND enforces
consistency — it is the single place the format lives, so no screen can
drift:

```ts
// src/ui/help-bar.tsx
export interface KeyHint { readonly keys: string; readonly label: string }  // e.g. { keys: 'Esc', label: 'Back' }
export function HelpBar({ hints }: { hints: readonly KeyHint[] }): JSX.Element;
// renders: [Esc] Back · [↑↓] Move · [Space] Select · [Enter] Confirm   (dim, one line)

// A shared vocabulary of the app's canonical hints so wording never drifts:
export const HINT: {
  readonly move: KeyHint;     // { keys: '↑↓', label: 'Move' }
  readonly select: KeyHint;   // { keys: 'Space', label: 'Select' }
  readonly open: KeyHint;     // { keys: 'Enter', label: 'Open' }
  readonly confirm: KeyHint;  // { keys: 'Enter', label: 'Confirm' }
  readonly back: KeyHint;     // { keys: 'Esc', label: 'Back' }
};
```

Each Ink screen renders `<HelpBar hints={[...]} />` at its bottom, passing
ONLY the keys active on that screen:

- Status dashboard: `[HINT.back]`
- Deploy view: `[HINT.back]`
- Phase 3 list-picker (future): `[HINT.move, HINT.select, HINT.confirm, HINT.back]`

Rules baked in: only active keys shown (no greyed-out phantom keys); Ctrl+C
never appears (OS interrupt, not an app control); the clack top-level menu
is untouched (its native `↑↓`/Enter hints already communicate this). Because
every screen sources its hint text from `HINT`, and the format from
`HelpBar`, adding a screen or changing wording is one edit, and the bar can
never disagree with the actual keybindings a reviewer reads in that screen's
`useInput`.

`HelpBar` and `HINT` are pure/presentational (a `HelpBar` line-formatting
helper can be unit-tested; the JSX itself is manually verified per UCT-12).

### Phase 1 consistency fix (in scope)

Align `src/ui/dashboard/Dashboard.tsx`: Esc = back to menu; remove the `q`
binding and the Ctrl+C→`process.exit(0)` "quit" handler so both TUI screens
obey the single rule (Esc = leave screen; quit only from the top menu).
Replace its ad-hoc footer with `<HelpBar hints={[HINT.back]} />`. Update the
Phase 1 spec/HOW-TO-USE accordingly.

## Error handling

- The reducer is total (every event maps to a defined next state); an
  unknown/out-of-order event is a no-op, never a throw.
- A failed AWS read inside the deploy still returns the existing structured
  `DeployResult` — the reporter surfaces it as `stageFailed` + the notes;
  the panel freezes red and persists.
- If Ink itself fails to mount (rare TTY edge), fall back to the
  `clackReporter` for that run — the deploy never depends on Ink to proceed.

## Testing

- `deploy-state.ts`: exhaustive reducer tests — full success sequence, each
  failure stage (migrate/roll/circuit-breaker-rollback/post-roll-verify/
  rollout-timeout/smoke), detail-buffer bounding, note capture, tone at each
  phase.
- `clackReporter`: a test asserting it emits the SAME spinner/note calls the
  current `deploy.ts` produces (guards the byte-for-byte non-goal). Reuses
  the existing deploy-gates test fixtures.
- Existing `deploy.ts` tests (`tests/deploy-gates.test.ts`,
  `tests/ecs-deploy.test.ts`, `tests/deploy-format.test.ts`) must stay green;
  `deployBackend` is exercised through the injected reporter (default clack)
  so its logic tests are unchanged in intent.
- `HelpBar` line-formatting helper: a small unit test asserting the rendered
  string for a given hint list (`[Esc] Back · [↑↓] Move …`) — the format
  contract the whole TUI depends on.
- The Ink render + Esc/detach wiring: manual TTY verification (Phase 1
  precedent), recorded in the PR.

## Docs to update

- `docs/HOW-TO-USE.md` — deploy is a live view; Esc detaches (deploy runs
  on); command mode unchanged. Correct the Phase 1 Status key wording (Esc
  only; no q).
- `docs/deploy-sequence.md` — note the view is presentational only; the
  failure-stage table is unchanged.
- `docs/README.md` — module map entries for `src/ui/deploy-view/` and the
  shared `src/ui/help-bar.tsx`.
- `docs/TUI-ROADMAP.md` — mark Phase 2 shipped when it lands; note the
  key-consistency alignment applied to Phase 1.

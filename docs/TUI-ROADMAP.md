# TUI Roadmap — Ink-powered interactive views

Owner-approved three-phase plan (2026-07-05) for evolving `uct`'s interactive
mode into a richer TUI. Each phase is designed, built, reviewed, and SHIPPED
before the next begins — one brainstorm → spec → plan → PR cycle per phase.
This file records the intent and the decisions already locked, so later
phases start from agreement instead of archaeology.

Standing principles (apply to every phase):

- **clack stays for sequential prompts** (menus, pickers, confirms — it
  already does arrow keys well). **Ink is for persistent, live-updating
  screens.** The two never render concurrently.
- **Command mode (`uct <action>`, `--ci`, `--json`) never changes behavior.**
  All TUI work is interactive-menu-only. Scripts and the future CI wrapper
  are sacred.
- No new flags for TUI features — the interactive menu IS the entry point.
- The UCT-12 lesson: TUI rendering is never exercised inside the node test
  runner. Logic is extracted pure and tested; rendering is manually verified
  in a real TTY.

---

## Phase 1 — Live status dashboard  ✅ shipped

Spec: `docs/superpowers/specs/2026-07-05-live-status-dashboard-design.md`

Selecting **Status** in the interactive menu opens a live Ink dashboard:
7-second polling, change-flash highlighting, a rolling event log narrating
observed transitions, and a deploy-aware auto-expanded layout with a
register→roll→verify→smoke→prune stage tracker whenever a rollout is in
progress. Esc returns to the menu (aligned with Phase 2's deploy view — see
below). Read-only; `deploy.ts` untouched; stage tracker driven purely by
inference from polled AWS state.

## Phase 2 — Concurrent deploy progress bars  ✅ shipped

Spec: `docs/superpowers/specs/2026-07-05-live-deploy-view-design.md`

Selecting **deploy** or **migrate** in the interactive menu opens a
persistent Ink view: every stage of the deploy sequence (preflight → build →
migrate gate → register → roll → verify → smoke → prune) visible with live
per-stage state and a scrolling roll-log pane, the circuit-breaker/rollback
path rendered prominently when it fires. Esc returns to the menu without
stopping the deploy (it keeps running on ECS; watch it via `status`/`logs`).
Command mode (`--ci`/non-TTY) is byte-for-byte unchanged clack output.

Landed as designed, with one refinement: rather than a separate per-stage
event file, `deployBackend`/`migrateOnly`/`build` emit typed stage events
directly to an injected `DeployReporter` seam (`ui/deploy-view/reporter.ts`)
— `clackReporter` reproduces today's clack calls verbatim (the default, and
what `--ci`/non-TTY use); `inkDeployReporter` feeds a pure reducer
(`ui/deploy-view/deploy-state.ts`) that drives the Ink panel
(`ui/deploy-view/DeployView.tsx`). This keeps the deploy LOGIC untouched
(only the report-progress call sites changed) while avoiding a file-based
IPC layer between the deploy process and its own UI.

The shared `HelpBar` (`ui/help-bar.tsx`) introduced here is also adopted by
the Phase 1 dashboard, and the dashboard's key legend was aligned to match
(Esc only, no more Esc/q) — both screens now render identical control
wording from the same single source of truth. Phase 3 will adopt HelpBar
too when its list-picker ships.

## Phase 3 — Arrow-key list navigation  ✅ shipped

Spec: `docs/superpowers/specs/2026-07-05-tui-phase3-list-picker-design.md`

A reusable Ink list-picker for screens whose data is a *list the operator
chooses from*, replacing type-a-number/scroll-raw-output interactions:

- `uct rollback` — pick the target revision from a navigable list of ACTIVE
  task-def revisions (with which one is live, ages, image shas).
- `uct prune` — review/deselect exactly which stale revisions get
  deregistered, with the keep-window and live-revision protection visible.
- Future candidates once the component exists: an ECR image browser, an
  audit-log viewer, the source-ref picker (currently clack `select`; only
  migrate if the reusable component is genuinely better, per the standing
  "clack stays for sequential prompts" principle).

Decisions already locked:

- Space toggles selection in multi-select lists, Enter confirms, Esc backs
  out without changes — consistent with the rest of the TUI.
- The component is built once, generically, in `src/ui/` and adopted
  per-command; each adoption keeps its existing confirm gates (rollback/
  prune confirmation semantics do not weaken).

Landed as designed. The reusable picker is `src/ui/list-picker/` — a pure
reducer (`list-picker-state.ts`, unit-tested), an Ink render
(`ListPicker.tsx`, never imported by tests), and a mount/resolve (`run.ts`).
Two refinements worth recording:

- `uct rollback` gained a real capability: interactive mode now targets ANY
  ACTIVE backend revision (rows show LIVE / image sha / age, with a passive
  forward-only footer note), where before it could only revert one step. The
  non-interactive/`--ci`/`--dry-run` path keeps the one-step
  `previousBackendRevision` behavior unchanged.
- `uct prune` is deselect-to-rescue: the computed stale set is pre-checked,
  Space rescues a row, kept + live revisions render locked for context, and
  the live revision is doubly protected (locked in the picker AND re-guarded
  in `deregisterTaskDefinitions`). The selected pick still passes through the
  existing `p.confirm` gate before any deregistration.

Command mode / `--ci` / `--dry-run` for both commands is byte-for-byte
unchanged (the picker only mounts behind the `interactiveTty` gate).

## Order and rationale

1 → 2 → 3. Phase 1 is pure-read (lowest risk, immediate daily value, and it
introduces the Ink toolchain). Phase 2 touches the deploy-critical path and
inherits a working dashboard to display its new event stream. Phase 3 is
pure UX polish on existing safe flows and reuses the component patterns the
first two phases establish.

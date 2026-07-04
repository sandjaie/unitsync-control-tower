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

## Phase 1 — Live status dashboard  ✅ designed, in progress

Spec: `docs/superpowers/specs/2026-07-05-live-status-dashboard-design.md`

Selecting **Status** in the interactive menu opens a live Ink dashboard:
7-second polling, change-flash highlighting, a rolling event log narrating
observed transitions, and a deploy-aware auto-expanded layout with a
register→roll→verify→smoke→prune stage tracker whenever a rollout is in
progress. Esc/q returns to the menu. Read-only; `deploy.ts` untouched;
stage tracker driven purely by inference from polled AWS state.

## Phase 2 — Concurrent deploy progress bars  ⏳ not started

Replace `uct deploy`'s sequential clack spinner lines with a persistent Ink
progress view: every stage of the deploy sequence (preflight → build →
migrate gate → register → roll → verify → smoke → prune) visible at once
with live per-stage state, the circuit-breaker/rollback path rendered
prominently when it fires.

Decisions already locked during Phase 1 brainstorming:

- **This is the phase that instruments `deploy.ts`** — `deployBackend` emits
  per-stage transition events to a local file (a per-stage sibling of the
  existing `~/.uct/audit.log`, exact path/format to be designed then).
  Deploy Safety Reviewer lane is in scope by definition here.
- **The Phase 1 dashboard upgrades for free:** its stage tracker component
  takes stage state as an input. When the event file exists (deploy running
  on this machine), the dashboard consumes it for precise stage display;
  AWS-state inference remains the fallback for rollouts triggered elsewhere
  (CI, another operator).
- Build/docker output handling (buildx is chatty) needs a design decision:
  capture-and-collapse vs. streaming into a scrollable Ink pane.

## Phase 3 — Arrow-key list navigation  ⏳ not started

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

## Order and rationale

1 → 2 → 3. Phase 1 is pure-read (lowest risk, immediate daily value, and it
introduces the Ink toolchain). Phase 2 touches the deploy-critical path and
inherits a working dashboard to display its new event stream. Phase 3 is
pure UX polish on existing safe flows and reuses the component patterns the
first two phases establish.

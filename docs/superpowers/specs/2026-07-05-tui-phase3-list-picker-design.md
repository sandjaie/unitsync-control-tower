# TUI Phase 3 — Arrow-key list navigation (reusable list-picker for rollback & prune)

Date: 2026-07-05
Status: Approved

Third phase of the owner-approved TUI roadmap (`docs/TUI-ROADMAP.md`). Phases 1
(live status dashboard) and 2 (live deploy view) shipped. This phase adds a
reusable Ink **list-picker** for interactive screens whose data is a *list the
operator chooses from*, and adopts it in `uct rollback` and `uct prune`.

## Standing principles (from the roadmap, apply here)

- clack stays for sequential prompts; Ink is for persistent live/interactive
  screens. The two never render concurrently.
- **Command mode (`uct <action>`, `--ci`, `--json`, `--dry-run`, non-TTY) never
  changes behavior.** All Phase 3 work is interactive-menu-only. Scripts and the
  future CI wrapper are sacred.
- No new flags for TUI features — the interactive menu IS the entry point.
- **UCT-12:** TUI rendering is never exercised inside the node test runner.
  Logic is extracted pure and tested; `.tsx` render files are never imported by
  a test; rendering is manually verified in a real TTY.
- Space toggles selection (multi-select), Enter confirms, Esc backs out with no
  changes — consistent across the TUI. The shared `HelpBar`/`HINT` vocabulary
  (`src/ui/help-bar.tsx`) is the single source of control wording.

## Problem

Two interactive flows present a *choice from a list* but do not let the operator
navigate one:

- **`uct rollback`** today reverts ONLY to the single immediately-previous
  ACTIVE revision (`previousBackendRevision` → one yes/no clack confirm). There
  is no list and no way to target an older revision.
- **`uct prune`** today shows a single blanket confirm ("deregister old
  revisions, keeping newest N per family?") with no per-revision review — the
  operator cannot rescue a specific revision from deregistration.

Phase 3 replaces both with arrow-key navigable lists built on one reusable
component.

## Goals

- One generic, reusable Ink list-picker (`src/ui/list-picker/`), built once,
  adopted per-command — supporting single-select (rollback) and
  multi-select-with-locked-rows (prune).
- `uct rollback` (interactive TTY): pick ANY ACTIVE backend revision as the
  revert target, from a newest-first list showing the live revision, image sha,
  and age. A passive forward-only footer note. Rolling back more than one
  revision is a real new capability.
- `uct prune` (interactive TTY): the computed stale set is pre-checked; Space
  deselects a row to rescue it; kept + live revisions are shown locked for
  context; Enter deregisters exactly the still-selected set.
- Existing confirm gates, post-roll verification, audit records, and the
  live-revision protection are preserved unchanged. The picker is UPSTREAM of
  the confirm — it selects a target, it does not weaken any gate.

## Non-goals

- No warning/blocking on multi-step rollback jumps beyond the passive footer
  note (owner decision: "any ACTIVE revision", passive cue only).
- No per-row "N revisions back" computation (owner decision: lean where it adds
  little).
- No enrichment (image sha / age) on prune rows — prune stays lean
  (owner decision: enrich rollback, lean prune).
- No adoption of the source-ref picker, ECR browser, or audit-log viewer this
  phase (future candidates once the component is proven).
- No `--json`/command-mode behavior change; those paths never mount the picker.

## Architecture

The reusable picker follows the established 4-layer deploy-view pattern.

### `src/ui/list-picker/list-picker-state.ts` — pure reducer (tested)

No Ink, no AWS, no timers. All decision logic lives here.

```ts
export type PickerMode = 'single' | 'multi';

export interface PickerRow {
  readonly id: string;        // stable identity (a task-def ARN here)
  readonly label: string;     // primary text, e.g. "rev 43"
  readonly badges: string[];  // e.g. ["LIVE", "a1b2c3d", "2h ago"] — may be empty
  readonly selectable: boolean; // false = locked (shown, never toggles/selects)
  readonly selected: boolean;   // initial selection state
}

export interface PickerState {
  readonly rows: PickerRow[];
  readonly cursor: number;    // index into rows; may rest on a locked row (to read it)
  readonly mode: PickerMode;
}

export type PickerEvent =
  | { readonly kind: 'moveUp' }
  | { readonly kind: 'moveDown' }
  | { readonly kind: 'toggle' };

export function initialPickerState(rows: PickerRow[], mode: PickerMode): PickerState;
export function reducePicker(state: PickerState, event: PickerEvent): PickerState;
export function selectedIds(state: PickerState): string[];   // ids of selected rows, in row order
export function cursorRow(state: PickerState): PickerRow | undefined;
```

Reducer semantics:
- `moveUp`/`moveDown`: cursor moves one row, clamped to `[0, rows.length-1]`.
  The cursor MAY land on a locked row (so the operator can read it); movement
  never skips.
- `toggle` on a `selectable: false` row → no-op (returns state unchanged).
- `toggle` in `'single'` mode → clears `selected` on all rows, sets it on the
  cursor row (single selection follows the toggle).
- `toggle` in `'multi'` mode → flips `selected` on the cursor row only.
- Enter/Esc are NOT reducer events — they terminate the picker and are handled
  in `run.ts`.

Invariant (asserted in tests): a locked row's `selected` never changes for any
event sequence.

### `src/ui/list-picker/ListPicker.tsx` — Ink render (never imported by tests)

Header comment: "no test imports this file (UCT-12)". A bordered panel (emerald
accent, matching Phases 1/2). One line per row: cursor caret `❯` on the cursor
row; in `'multi'` mode a `[x]`/`[ ]` checkbox (locked rows render a dimmed `[·]`
or a badge instead of a checkbox); the label; then space-separated badges.
Locked rows are dimmed. Below the list, an optional single-line `note` (the
forward-only reminder for rollback). At the bottom, `<HelpBar hints={…}/>` built
from `HINT` — rollback: `[↑↓] Move · [Enter] Confirm · [Esc] Back`; prune:
`[↑↓] Move · [Space] Select · [Enter] Confirm · [Esc] Back`.

`useInput` maps: `key.upArrow`→`{kind:'moveUp'}`, `key.downArrow`→`{kind:'moveDown'}`,
`input === ' '`→`{kind:'toggle'}` (both modes; in single mode Space selects the
cursor row), `key.return`→confirm (resolve with current `selectedIds`),
`key.escape`→back (resolve cancelled). Ctrl+C stays OS interrupt.

### `src/ui/list-picker/run.ts` — mount + resolve

```ts
export interface ListPickerConfig {
  readonly title: string;          // e.g. "Rollback → Staging backend"
  readonly rows: PickerRow[];
  readonly mode: PickerMode;
  readonly note?: string;          // passive footer line (forward-only reminder)
}

export type PickerResult =
  | { readonly confirmed: true; readonly ids: string[] }
  | { readonly confirmed: false };

export function runListPicker(config: ListPickerConfig): Promise<PickerResult>;
```

Mounts the Ink element, resolves on Enter (`{confirmed:true, ids}`) or Esc
(`{confirmed:false}`), and calls `app.unmount()` before resolving in BOTH paths
(the Phase 2 lesson — never leave the view mounted). `waitUntilExit()` is awaited
so the terminal is clean before the command continues.

## Data flow

The command fetches domain data, maps it to `PickerRow[]`, runs the picker, then
runs its EXISTING confirm gate + mutation + audit. The picker never touches AWS.

## Command adoptions

Both gate on the deploy-view's interactive-TTY check:
`const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);`
In `index.ts` `runAction`, the `rollback`/`prune` cases add: if `interactiveTty`
and `!ctx.opts.dryRun`, run the picker-driven flow; else the existing clack
path, byte-for-byte unchanged.

### `uct rollback` — single-select, enriched rows

New AWS support in `src/aws/ecs.ts`:
- Export the existing (currently unexported) `listActiveFamilyArns(clients, family): Promise<string[]>`.
- Add:
  ```ts
  export interface RevisionRow {
    readonly arn: string;
    readonly revision: number;      // parsed from the ARN tail
    readonly isLive: boolean;
    readonly imageSha: string | null;   // via deployTagSha on the backend image tag
    readonly registeredAt: Date | null; // from DescribeTaskDefinition
  }
  export async function activeBackendRevisions(clients: AwsClients, env: EnvConfig): Promise<RevisionRow[]>;
  ```
  Lists ACTIVE backend ARNs newest-first, one `DescribeTaskDefinition` per
  revision for `registeredAt` + image, flags the live one against
  `liveTaskDef`. A per-revision describe failure degrades that row
  (`imageSha: null`, `registeredAt: null`) rather than aborting the list.

`rollback.ts` (interactive branch):
- If `activeBackendRevisions` yields no non-live revision → do not mount; fall
  through to today's `previousBackendRevision`-null "no previous revision" error.
- Map each `RevisionRow` → `PickerRow`: `label = 'rev ' + revision`; badges =
  `LIVE` (live row) / `imageSha` (or `—`) / relative age via the existing
  `relativeAge` (or `—`); the live row is `selectable: false` (cannot roll back
  to what's already live). `mode: 'single'`. The reducer's initial selection is
  the newest non-live row. `note` = the forward-only reminder.
- `runListPicker` → if `confirmed` with an id, that ARN is the target; run the
  EXISTING confirm gate (`p.confirm` "Roll … → …?"), `rollService` +
  `waitServiceStable` + post-roll verify + `recordAudit({action:'rollback',…})`,
  all unchanged. `undefined`/cancelled → today's cancel wording, no mutation.
- `previousBackendRevision` stays — used by the non-TTY/`--ci`/`--dry-run` paths
  and as the default cursor hint.

Forward-only footer note (verbatim):
> DB is forward-only — the target must be schema-compatible with the
> already-migrated DB. UCT does not roll back the DB.

### `uct prune` — multi-select, lean rows, deselect-to-rescue

Reuses `pruneCandidates(clients, env, keep): Promise<FamilyPrunePlan[]>` as-is
(no new fetch). `prune.ts` (interactive branch):
- If every family's `wouldDeregister` is empty → do not mount; print today's
  "nothing to prune" and return.
- Map to `PickerRow[]`, grouped per family (`backendTaskFamily`,
  `flywayTaskFamily`): `wouldDeregister` rows → `selectable: true,
  selected: true` (pre-checked; deselect to rescue); `kept` rows → `selectable:
  false` with a `KEPT` badge; the live revision → `selectable: false` with a
  `LIVE` badge. Lean rows: `rev N` + badge only, no per-row fetch. `mode: 'multi'`.
- `runListPicker` → if `confirmed`, the still-selected ids are deregistered via a
  new explicit-ARN sibling:
  ```ts
  export async function deregisterTaskDefinitions(
    clients: AwsClients, env: EnvConfig, arns: string[],
  ): Promise<PruneResult[]>;
  ```
  which deregisters exactly the given ARNs (grouped into `PruneResult` per
  family for the audit), and NEVER deregisters the live revision even if passed
  (defense in depth — it re-checks `liveTaskDef`). Empty selection → no-op with
  today's "nothing to deregister" message. The EXISTING confirm gate and
  `recordAudit` semantics are preserved.
- `pruneDeployTaskDefinitions` (keep-window recompute) stays — used by non-TTY/
  `--ci`/`--dry-run`.

## Error handling

- **Degenerate lists** never mount the picker (rollback with only the live
  revision; prune with nothing stale) — the command falls through to today's
  behavior/messages.
- **Esc** → `{confirmed:false}` → today's cancel wording, no mutation.
- **Rescue-everything** (prune) → confirmed but empty set → no-op, "nothing to
  deregister".
- **AWS failure while building rows** propagates before the picker mounts; a
  single per-revision describe failure degrades that one row (`—`), never aborts
  the list.
- **Terminal safety:** `run.ts` unmounts before resolving on both Enter and Esc
  (Phase 2 fix). Ctrl+C untouched (OS interrupt).
- **Confirm gates unchanged:** the picker chooses a target upstream of the
  existing clack confirm; rollback/prune safety semantics do not weaken.

## Testing

UCT-12: no test imports a `.tsx`. Tests target pure logic + AWS seams.

- **`list-picker-state.ts`** (new `tests/list-picker-state.test.ts`,
  reducer-style like `deploy-state.test.ts`): cursor up/down clamp at both ends;
  `toggle` no-op on locked rows; single-mode selection moves to the cursor row;
  multi-mode flips only the cursor row; `selectedIds` order; the locked-row
  invariant (a locked row's `selected` never changes over any event sequence).
- **Row-mapping helpers** (pure, extracted from `rollback.ts`/`prune.ts` so they
  test without AWS/Ink): given `RevisionRow[]` → assert `PickerRow[]` (live row
  locked, newest non-live pre-selected, badges/label correct); given
  `FamilyPrunePlan[]` → assert doomed rows pre-checked+selectable, kept rows
  locked with `KEPT`, live row locked with `LIVE`.
- **New AWS functions** via the existing `fakeClients` fixture (like the
  `pruneDeployTaskDefinitions`/`previousBackendRevision` tests):
  `activeBackendRevisions` (pagination, newest-first, live-flagging, degraded
  row on describe failure); `deregisterTaskDefinitions` (deregisters exactly the
  given ARNs; never the live revision even if passed).
- **`ListPicker.tsx` / `run.ts`** — manually TTY-verified; steps recorded in the
  plan. Never in the runner.
- **Regression:** existing `tests/ecs.test.ts`, `tests/ecs-deploy.test.ts`,
  `tests/cli-features.test.ts` stay green; command-mode/`--ci`/`--dry-run`
  output for rollback/prune is unchanged (those paths never reach the picker).

## Files

- Create: `src/ui/list-picker/list-picker-state.ts`, `.../ListPicker.tsx`,
  `.../run.ts`
- Modify: `src/aws/ecs.ts` (export `listActiveFamilyArns`; add
  `activeBackendRevisions`, `RevisionRow`, `deregisterTaskDefinitions`),
  `src/commands/rollback.ts` (interactive picker branch + row-mapping helper),
  `src/commands/prune.ts` (interactive picker branch + row-mapping helper),
  `src/index.ts` (`rollback`/`prune` cases gate on `interactiveTty`)
- Test: `tests/list-picker-state.test.ts`, plus cases added to
  `tests/ecs.test.ts`/`tests/ecs-deploy.test.ts` and the rollback/prune
  row-mapping helper tests
- Docs: `docs/TUI-ROADMAP.md` (mark Phase 3 shipped with the refinements),
  `docs/deploy-sequence.md` if rollback/prune wording needs it

## Docs to update on completion

- `docs/TUI-ROADMAP.md` — Phase 3 → shipped, note the "any ACTIVE revision"
  rollback capability and the deselect-to-rescue prune list.
- `docs/HOW-TO-USE.md` — the new interactive rollback/prune navigation.

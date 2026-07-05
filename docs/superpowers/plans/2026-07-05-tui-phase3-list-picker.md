# TUI Phase 3 — Reusable List-Picker (rollback & prune) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a reusable arrow-key Ink list-picker and adopt it in interactive `uct rollback` (single-select over any ACTIVE revision) and `uct prune` (multi-select, deselect-to-rescue), leaving command-mode/`--ci`/`--dry-run` byte-for-byte unchanged.

**Architecture:** One generic picker in `src/ui/list-picker/` as the established 4-layer pattern — a pure reducer (`list-picker-state.ts`, unit-tested), an Ink render (`ListPicker.tsx`, never imported by tests), and a mount/resolve (`run.ts`). New ECS seams (`activeBackendRevisions`, `deregisterTaskDefinitions`, exported `listActiveFamilyArns`) feed already-built `PickerRow[]`. Each command maps domain data → rows, runs the picker behind an `interactiveTty` gate, then runs its EXISTING confirm gate + mutation + audit.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), Ink v7 + React 19, `@clack/prompts` (unchanged clack path), Node `node:test` + `node:assert/strict`, AWS SDK v3 ECS client.

## Global Constraints

- **Command mode (`uct <action>`, `--ci`, `--json`, `--dry-run`, non-TTY) never changes behavior.** The picker only mounts in the interactive branch, gated on `!ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY)`. — spec §Standing principles.
- **UCT-12:** no test imports a `.tsx`. Every `.tsx` carries the header comment "no test imports this file (UCT-12)". Logic is in the pure reducer/helpers; rendering is manually TTY-verified. — spec §Standing principles.
- **Space toggles, Enter confirms, Esc backs out with no changes.** Control wording comes from `src/ui/help-bar.tsx`'s `HINT`/`HelpBar`. — spec §Standing principles.
- **Existing confirm gates, post-roll verification, audit records, and live-revision protection are preserved.** The picker is upstream of the confirm; it selects a target, it does not weaken any gate. — spec §Goals.
- Import specifiers use the `.js` extension (ESM). Tests live under `tests/` and run via `npm test` (glob `tests/*.test.ts`).
- `no new flags` — the interactive menu is the entry point.

---

### Task 1: Pure list-picker reducer

**Files:**
- Create: `src/ui/list-picker/list-picker-state.ts`
- Test: `tests/list-picker-state.test.ts`

**Interfaces:**
- Consumes: nothing (leaf module).
- Produces (later tasks + the render layer rely on these):
  - `type PickerMode = 'single' | 'multi'`
  - `interface PickerRow { readonly id: string; readonly label: string; readonly badges: string[]; readonly selectable: boolean; readonly selected: boolean }`
  - `interface PickerState { readonly rows: PickerRow[]; readonly cursor: number; readonly mode: PickerMode }`
  - `type PickerEvent = { readonly kind: 'moveUp' } | { readonly kind: 'moveDown' } | { readonly kind: 'toggle' }`
  - `function initialPickerState(rows: PickerRow[], mode: PickerMode): PickerState`
  - `function reducePicker(state: PickerState, event: PickerEvent): PickerState`
  - `function selectedIds(state: PickerState): string[]`
  - `function cursorRow(state: PickerState): PickerRow | undefined`

- [ ] **Step 1: Write the failing tests**

Create `tests/list-picker-state.test.ts`:

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  initialPickerState,
  reducePicker,
  selectedIds,
  cursorRow,
  type PickerRow,
  type PickerEvent,
} from '../src/ui/list-picker/list-picker-state.js';

function rows(spec: Array<[string, boolean, boolean]>): PickerRow[] {
  // [id, selectable, selected]
  return spec.map(([id, selectable, selected]) => ({ id, label: id, badges: [], selectable, selected }));
}
const run = (rs: PickerRow[], mode: 'single' | 'multi', events: PickerEvent[]) =>
  events.reduce(reducePicker, initialPickerState(rs, mode));

describe('reducePicker cursor movement', () => {
  const rs = rows([['a', true, false], ['b', true, false], ['c', true, false]]);

  it('starts at cursor 0', () => {
    assert.equal(initialPickerState(rs, 'single').cursor, 0);
  });

  it('moves down and clamps at the last row', () => {
    const s = run(rs, 'single', [{ kind: 'moveDown' }, { kind: 'moveDown' }, { kind: 'moveDown' }]);
    assert.equal(s.cursor, 2);
  });

  it('moves up and clamps at the first row', () => {
    const s = run(rs, 'single', [{ kind: 'moveDown' }, { kind: 'moveUp' }, { kind: 'moveUp' }]);
    assert.equal(s.cursor, 0);
  });

  it('cursor may rest on a locked row (movement never skips)', () => {
    const locked = rows([['a', true, false], ['b', false, false], ['c', true, false]]);
    const s = run(locked, 'single', [{ kind: 'moveDown' }]);
    assert.equal(cursorRow(s)?.id, 'b');
  });
});

describe('reducePicker single-select', () => {
  const rs = rows([['a', true, false], ['b', true, false], ['c', true, false]]);

  it('toggle selects the cursor row and clears any other selection', () => {
    const s = run(rs, 'single', [{ kind: 'toggle' }, { kind: 'moveDown' }, { kind: 'toggle' }]);
    assert.deepEqual(selectedIds(s), ['b']); // only the last toggled row
  });
});

describe('reducePicker multi-select', () => {
  const rs = rows([['a', true, false], ['b', true, false], ['c', true, false]]);

  it('toggle flips only the cursor row, accumulating selections', () => {
    const s = run(rs, 'multi', [{ kind: 'toggle' }, { kind: 'moveDown' }, { kind: 'moveDown' }, { kind: 'toggle' }]);
    assert.deepEqual(selectedIds(s), ['a', 'c']); // in row order
  });

  it('toggling a selected row deselects it', () => {
    const pre = rows([['a', true, true], ['b', true, true]]);
    const s = run(pre, 'multi', [{ kind: 'toggle' }]); // toggle row a off
    assert.deepEqual(selectedIds(s), ['b']);
  });
});

describe('reducePicker locked-row invariant', () => {
  it('toggle on a locked row is a no-op in both modes', () => {
    const locked = rows([['a', false, false], ['b', false, true]]);
    for (const mode of ['single', 'multi'] as const) {
      const s = run(locked, mode, [{ kind: 'toggle' }, { kind: 'moveDown' }, { kind: 'toggle' }]);
      // a stays unselected, b stays selected — neither locked row changed
      assert.deepEqual(selectedIds(s), ['b'], `mode ${mode}`);
    }
  });

  it("a locked row's selected never changes over an event sequence", () => {
    const locked = rows([['keep', false, false], ['x', true, false], ['live', false, true]]);
    const events: PickerEvent[] = [
      { kind: 'toggle' }, { kind: 'moveDown' }, { kind: 'toggle' },
      { kind: 'moveDown' }, { kind: 'toggle' },
    ];
    const s = run(locked, 'multi', events);
    const byId = Object.fromEntries(s.rows.map((r) => [r.id, r.selected]));
    assert.equal(byId.keep, false);
    assert.equal(byId.live, true);
    assert.equal(byId.x, true); // the only selectable row got selected
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tests/list-picker-state.test.ts 2>&1 | tail -20`
Expected: FAIL — module `../src/ui/list-picker/list-picker-state.js` does not exist / exports missing.

- [ ] **Step 3: Write the implementation**

Create `src/ui/list-picker/list-picker-state.ts`:

```ts
/**
 * File: src/ui/list-picker/list-picker-state.ts
 * Purpose: Pure state + reducer for the reusable Ink list-picker (Phase 3).
 *   All cursor/selection/clamp logic lives here so the render layer stays thin
 *   and this can be unit-tested without Ink or a TTY (UCT-12). Enter/Esc are
 *   NOT events here — they terminate the picker and are handled in run.ts.
 * Consumers: ui/list-picker/ListPicker.tsx, ui/list-picker/run.ts,
 *   commands/rollback.ts, commands/prune.ts (row mapping + result read).
 * Feature: UnitSync deploy control tower — Phase 3 list navigation.
 */

export type PickerMode = 'single' | 'multi';

export interface PickerRow {
  readonly id: string;
  readonly label: string;
  readonly badges: string[];
  readonly selectable: boolean;
  readonly selected: boolean;
}

export interface PickerState {
  readonly rows: PickerRow[];
  readonly cursor: number;
  readonly mode: PickerMode;
}

export type PickerEvent =
  | { readonly kind: 'moveUp' }
  | { readonly kind: 'moveDown' }
  | { readonly kind: 'toggle' };

export function initialPickerState(rows: PickerRow[], mode: PickerMode): PickerState {
  return { rows, cursor: 0, mode };
}

export function reducePicker(state: PickerState, event: PickerEvent): PickerState {
  switch (event.kind) {
    case 'moveUp':
      return { ...state, cursor: Math.max(0, state.cursor - 1) };
    case 'moveDown':
      return { ...state, cursor: Math.min(state.rows.length - 1, state.cursor + 1) };
    case 'toggle': {
      const target = state.rows[state.cursor];
      if (!target || !target.selectable) return state; // locked rows never change
      const rows = state.rows.map((row, i) => {
        if (i === state.cursor) return { ...row, selected: !row.selected };
        // single-select: selecting one clears the others (locked rows untouched)
        if (state.mode === 'single' && row.selectable) return { ...row, selected: false };
        return row;
      });
      return { ...state, rows };
    }
  }
}

export function selectedIds(state: PickerState): string[] {
  return state.rows.filter((r) => r.selected).map((r) => r.id);
}

export function cursorRow(state: PickerState): PickerRow | undefined {
  return state.rows[state.cursor];
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/list-picker-state.test.ts 2>&1 | tail -20`
Expected: PASS — all reducer cases green.

- [ ] **Step 5: Commit**

```bash
git add src/ui/list-picker/list-picker-state.ts tests/list-picker-state.test.ts
git commit -m "feat(ui): pure reducer for the reusable list-picker (Phase 3)

Cursor movement (clamped, may rest on locked rows), single- vs multi-select
toggling, and the locked-row invariant (a non-selectable row never changes).
No Ink, no AWS — unit-tested per UCT-12."
```

---

### Task 2: Ink render + mount/resolve (manual TTY verification)

**Files:**
- Create: `src/ui/list-picker/ListPicker.tsx`, `src/ui/list-picker/run.ts`
- No unit test (UCT-12 — `.tsx`/Ink mount is manually TTY-verified).

**Interfaces:**
- Consumes: Task 1's `PickerRow`, `PickerMode`, `PickerState`, `reducePicker`, `initialPickerState`, `selectedIds`; `HelpBar`, `HINT` from `src/ui/help-bar.tsx`.
- Produces:
  - `interface ListPickerConfig { readonly title: string; readonly rows: PickerRow[]; readonly mode: PickerMode; readonly note?: string }`
  - `type PickerResult = { readonly confirmed: true; readonly ids: string[] } | { readonly confirmed: false }`
  - `function runListPicker(config: ListPickerConfig): Promise<PickerResult>`

- [ ] **Step 1: Write the render component**

Create `src/ui/list-picker/ListPicker.tsx`:

```tsx
/**
 * File: src/ui/list-picker/ListPicker.tsx
 * Purpose: Ink render for the reusable list-picker. Bordered emerald panel,
 *   one line per row (cursor caret, multi-select checkbox, badges, locked rows
 *   dimmed), an optional passive footer note, and the shared HelpBar.
 *   no test imports this file (UCT-12) — rendering is manually TTY-verified.
 * Consumers: ui/list-picker/run.ts.
 * Feature: UnitSync deploy control tower — Phase 3 list navigation.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import { HelpBar, HINT } from '../help-bar.js';
import {
  reducePicker,
  initialPickerState,
  selectedIds,
  type PickerRow,
  type PickerMode,
} from './list-picker-state.js';

export function ListPicker(props: {
  readonly title: string;
  readonly rows: PickerRow[];
  readonly mode: PickerMode;
  readonly note?: string;
  readonly onConfirm: (ids: string[]) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(props.rows, props.mode));

  useInput((input, key) => {
    if (key.escape) return props.onBack();
    if (key.return) return props.onConfirm(selectedIds(state));
    if (key.upArrow) return dispatch({ kind: 'moveUp' });
    if (key.downArrow) return dispatch({ kind: 'moveDown' });
    if (input === ' ') return dispatch({ kind: 'toggle' });
  });

  const hints =
    props.mode === 'multi'
      ? [HINT.move, HINT.select, HINT.confirm, HINT.back]
      : [HINT.move, HINT.confirm, HINT.back];

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="green" paddingX={1}>
      <Text color="green" bold>{props.title}</Text>
      <Box flexDirection="column" marginTop={1}>
        {state.rows.map((row, i) => {
          const cursor = i === state.cursor ? '❯' : ' ';
          const box = props.mode === 'multi'
            ? row.selectable ? (row.selected ? '[x]' : '[ ]') : '[·]'
            : row.selectable ? (row.selected ? '(o)' : '( )') : '   ';
          const badges = row.badges.length ? `  ${row.badges.join(' · ')}` : '';
          return (
            <Text key={row.id} dimColor={!row.selectable} color={i === state.cursor ? 'cyan' : undefined}>
              {`${cursor} ${box} ${row.label}${badges}`}
            </Text>
          );
        })}
      </Box>
      {props.note ? (
        <Box marginTop={1}><Text dimColor>{props.note}</Text></Box>
      ) : null}
      <Box marginTop={1}><HelpBar hints={hints} /></Box>
    </Box>
  );
}
```

- [ ] **Step 2: Write the mount/resolve**

Create `src/ui/list-picker/run.ts`:

```ts
/**
 * File: src/ui/list-picker/run.ts
 * Purpose: Mount the Ink list-picker and resolve the operator's choice — a set
 *   of selected ids on Enter, or cancelled on Esc. Unmounts BEFORE resolving in
 *   both paths so the terminal is clean before the caller continues (the Phase 2
 *   lesson: never leave the Ink view mounted).
 * Consumers: commands/rollback.ts, commands/prune.ts.
 * Feature: UnitSync deploy control tower — Phase 3 list navigation.
 */
import React from 'react';
import { render } from 'ink';
import { ListPicker } from './ListPicker.js';
import type { PickerRow, PickerMode } from './list-picker-state.js';

export interface ListPickerConfig {
  readonly title: string;
  readonly rows: PickerRow[];
  readonly mode: PickerMode;
  readonly note?: string;
}

export type PickerResult =
  | { readonly confirmed: true; readonly ids: string[] }
  | { readonly confirmed: false };

export async function runListPicker(config: ListPickerConfig): Promise<PickerResult> {
  let outcome: PickerResult = { confirmed: false };
  const app = render(
    React.createElement(ListPicker, {
      title: config.title,
      rows: config.rows,
      mode: config.mode,
      note: config.note,
      onConfirm: (ids: string[]) => {
        outcome = { confirmed: true, ids };
        app.unmount();
      },
      onBack: () => {
        outcome = { confirmed: false };
        app.unmount();
      },
    }),
  );
  await app.waitUntilExit();
  return outcome;
}
```

- [ ] **Step 3: Typecheck and lint (no unit test — UCT-12)**

Run: `npm run test:typecheck && npm run lint 2>&1 | tail -15`
Expected: PASS — the `.tsx`/Ink files compile and lint clean. (They are never run by `npm test`.)

- [ ] **Step 4: Verify the full suite still passes (nothing imports the .tsx)**

Run: `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" | tail -3`
Expected: PASS — suite unchanged (247+ tests), because no test imports the new render files.

- [ ] **Step 5: Commit**

```bash
git add src/ui/list-picker/ListPicker.tsx src/ui/list-picker/run.ts
git commit -m "feat(ui): Ink render + mount for the reusable list-picker (Phase 3)

Bordered emerald panel, per-row cursor/checkbox/badges (locked rows dimmed),
optional passive footer note, shared HelpBar. run.ts resolves the selected
ids on Enter or cancelled on Esc, unmounting before resolving in both paths.
Manually TTY-verified; no test imports these files (UCT-12)."
```

---

### Task 3: ECS seams — active revisions + explicit-ARN deregister

**Files:**
- Modify: `src/aws/ecs.ts` (export `listActiveFamilyArns` at line 494; add `RevisionRow`, `activeBackendRevisions`, `deregisterTaskDefinitions`)
- Test: `tests/ecs-deploy.test.ts` (add cases; it already tests `previousBackendRevision`/`pruneDeployTaskDefinitions` with `fakeClients`)

**Interfaces:**
- Consumes: existing `liveTaskDef`, `familyOf`, `listActiveFamilyArns`, `planFamilyPrune`, `DescribeTaskDefinitionCommand`, `DeregisterTaskDefinitionCommand`, `PruneResult`; `deployTagSha` from `../build/docker.js`; `env.ecs.backendTaskFamily`, `env.ecs.flywayTaskFamily`, `env.ecs.backendContainer`.
- Produces:
  - `export async function listActiveFamilyArns(clients: AwsClients, family: string): Promise<string[]>` (was private — now exported, body unchanged)
  - `export interface RevisionRow { readonly arn: string; readonly revision: number; readonly isLive: boolean; readonly imageSha: string | null; readonly registeredAt: string | null }`
  - `export async function activeBackendRevisions(clients: AwsClients, env: EnvConfig): Promise<RevisionRow[]>` (newest-first; the live one flagged; a per-revision describe failure degrades that row to `imageSha: null, registeredAt: null`)
  - `export async function deregisterTaskDefinitions(clients: AwsClients, env: EnvConfig, arns: string[]): Promise<PruneResult[]>` (deregisters exactly `arns`, grouped per family into `PruneResult`; NEVER the live revision even if passed)

Note: `RevisionRow.registeredAt` is an ISO string (or null), not a `Date` — the spec said "Date | null" but the row-mapping in Task 4 calls `relativeAge(isoStart, nowMs)` which takes an ISO string, and `Date.now()` is unavailable in some pure contexts; keeping it a string keeps the mapping pure and matches `relativeAge`'s signature.

- [ ] **Step 1: Write the failing tests**

Add to `tests/ecs-deploy.test.ts` (import `activeBackendRevisions`, `deregisterTaskDefinitions`, `listActiveFamilyArns` from `../src/aws/ecs.js`, and reuse the file's existing `testEnv`/`fakeClients` fixtures). Add:

```ts
describe('activeBackendRevisions (rollback picker data)', () => {
  const env = testEnv();
  const fam = env.ecs.backendTaskFamily;
  const arn = (rev: number) => `arn:aws:ecs:x:1:task-definition/${fam}:${rev}`;

  function handlers(liveRev: number) {
    return {
      // newest-first ACTIVE list
      ListTaskDefinitionsCommand: { taskDefinitionArns: [arn(43), arn(42), arn(41)] },
      // liveTaskDef reads the service's current task-def
      DescribeServicesCommand: {
        services: [{ taskDefinition: arn(liveRev), deployments: [{ status: 'PRIMARY', taskDefinition: arn(liveRev) }] }],
      },
      // per-revision DescribeTaskDefinition — return image + registeredAt keyed off the requested arn
      DescribeTaskDefinitionCommand: (input: { taskDefinition: string }) => {
        const rev = Number(input.taskDefinition.split(':').pop());
        return {
          taskDefinition: {
            registeredAt: new Date(1_700_000_000_000 + rev * 1000),
            containerDefinitions: [
              { name: env.ecs.backendContainer, image: `repo:develop-abc123${rev}-20260101000000-1-aa` },
            ],
          },
        };
      },
    };
  }

  it('lists revisions newest-first, flags the live one, extracts sha + registeredAt', async () => {
    const { clients } = fakeClients(handlers(42));
    const rows = await activeBackendRevisions(clients, env);
    assert.deepEqual(rows.map((r) => r.revision), [43, 42, 41]);
    assert.deepEqual(rows.map((r) => r.isLive), [false, true, false]);
    assert.equal(rows[0].imageSha, 'abc12343'.slice(0, 7)); // deployTagSha of the tag
    assert.equal(typeof rows[0].registeredAt, 'string');
  });

  it('degrades a row whose DescribeTaskDefinition fails (sha/age null) rather than aborting', async () => {
    const { clients } = fakeClients({
      ListTaskDefinitionsCommand: { taskDefinitionArns: [arn(43), arn(42)] },
      DescribeServicesCommand: { services: [{ taskDefinition: arn(42), deployments: [{ status: 'PRIMARY', taskDefinition: arn(42) }] }] },
      DescribeTaskDefinitionCommand: () => { throw new Error('describe boom'); },
    });
    const rows = await activeBackendRevisions(clients, env);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].imageSha, null);
    assert.equal(rows[0].registeredAt, null);
    assert.equal(rows[1].isLive, true); // liveTaskDef still worked
  });
});

describe('deregisterTaskDefinitions (explicit-ARN prune from the picker)', () => {
  const env = testEnv();
  const bfam = env.ecs.backendTaskFamily;
  const ffam = env.ecs.flywayTaskFamily;
  const barn = (rev: number) => `arn:aws:ecs:x:1:task-definition/${bfam}:${rev}`;
  const farn = (rev: number) => `arn:aws:ecs:x:1:task-definition/${ffam}:${rev}`;

  it('deregisters exactly the given ARNs, grouped per family', async () => {
    const deregistered: string[] = [];
    const { clients } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: barn(43), deployments: [{ status: 'PRIMARY', taskDefinition: barn(43) }] }] },
      DeregisterTaskDefinitionCommand: (input: { taskDefinition: string }) => {
        deregistered.push(input.taskDefinition);
        return {};
      },
    });
    const results = await deregisterTaskDefinitions(clients, env, [barn(40), barn(41), farn(9)]);
    assert.deepEqual(deregistered.sort(), [barn(40), barn(41), farn(9)].sort());
    const backend = results.find((r) => r.family === bfam);
    const flyway = results.find((r) => r.family === ffam);
    assert.deepEqual(backend?.deregistered.sort(), [barn(40), barn(41)].sort());
    assert.deepEqual(flyway?.deregistered, [farn(9)]);
  });

  it('never deregisters the live revision, even if passed', async () => {
    const deregistered: string[] = [];
    const { clients } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: barn(43), deployments: [{ status: 'PRIMARY', taskDefinition: barn(43) }] }] },
      DeregisterTaskDefinitionCommand: (input: { taskDefinition: string }) => {
        deregistered.push(input.taskDefinition);
        return {};
      },
    });
    const results = await deregisterTaskDefinitions(clients, env, [barn(43), barn(40)]); // barn(43) is live
    assert.deepEqual(deregistered, [barn(40)]); // live NOT deregistered
    const backend = results.find((r) => r.family === bfam);
    assert.deepEqual(backend?.deregistered, [barn(40)]);
  });
});
```

Note: if the file's `fakeClients` fixture does not already support function-valued handlers (receiving the command input), extend the shared fixture in `tests/fixtures.ts` to call the handler with `command.input` when the mapped value is a function — the `migration-candidates.test.ts` fixture already relies on function handlers (`DescribeServicesCommand: () => { throw … }`), so this support exists; the value-returning form used here works the same way.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tests/ecs-deploy.test.ts 2>&1 | tail -20`
Expected: FAIL — `activeBackendRevisions` / `deregisterTaskDefinitions` are not exported.

- [ ] **Step 3: Export `listActiveFamilyArns`**

In `src/aws/ecs.ts` line 494, change:
```ts
async function listActiveFamilyArns(clients: AwsClients, family: string): Promise<string[]> {
```
to:
```ts
export async function listActiveFamilyArns(clients: AwsClients, family: string): Promise<string[]> {
```
(Body unchanged.)

- [ ] **Step 4: Add `RevisionRow` + `activeBackendRevisions`**

Add near `previousBackendRevision` in `src/aws/ecs.ts` (import `deployTagSha` at the top: `import { deployTagSha } from '../build/docker.js';` if not already imported):

```ts
export interface RevisionRow {
  readonly arn: string;
  readonly revision: number;
  readonly isLive: boolean;
  readonly imageSha: string | null;
  readonly registeredAt: string | null; // ISO string, or null if the describe failed
}

/**
 * The ACTIVE backend revisions as rows for the rollback picker: newest-first,
 * the live one flagged, each enriched with its image sha + registeredAt via one
 * DescribeTaskDefinition. A per-revision describe failure degrades THAT row
 * (sha/age null) rather than aborting the whole list — the operator can still
 * pick by revision number.
 */
export async function activeBackendRevisions(
  clients: AwsClients,
  env: EnvConfig,
): Promise<RevisionRow[]> {
  const [arns, live] = await Promise.all([
    listActiveFamilyArns(clients, env.ecs.backendTaskFamily),
    liveTaskDef(clients, env),
  ]);
  return Promise.all(
    arns.map(async (arn): Promise<RevisionRow> => {
      const revision = Number(arn.slice(arn.lastIndexOf(':') + 1)) || 0;
      const base = { arn, revision, isLive: arn === live };
      try {
        const described = await clients.ecs.send(
          new DescribeTaskDefinitionCommand({ taskDefinition: arn }),
        );
        const td = described.taskDefinition;
        const image = td?.containerDefinitions?.find(
          (c) => c.name === env.ecs.backendContainer,
        )?.image;
        const tag = image?.split(':').pop() ?? '';
        return {
          ...base,
          imageSha: deployTagSha(tag),
          registeredAt: td?.registeredAt ? new Date(td.registeredAt).toISOString() : null,
        };
      } catch {
        return { ...base, imageSha: null, registeredAt: null };
      }
    }),
  );
}
```

- [ ] **Step 5: Add `deregisterTaskDefinitions`**

Add after `pruneDeployTaskDefinitions` in `src/aws/ecs.ts`:

```ts
/**
 * Deregister EXACTLY the given ARNs (the operator's picker selection), grouped
 * per family into PruneResult for the audit. Defense in depth: the revision the
 * service is currently on is NEVER deregistered even if passed — re-pointing to
 * it must stay possible. `kept` is left empty here (the picker owns the keep
 * decision, not a keep-window); the audit reads `deregistered`.
 */
export async function deregisterTaskDefinitions(
  clients: AwsClients,
  env: EnvConfig,
  arns: string[],
): Promise<PruneResult[]> {
  const live = await liveTaskDef(clients, env);
  const families = [env.ecs.backendTaskFamily, env.ecs.flywayTaskFamily];
  const results: PruneResult[] = [];
  for (const family of families) {
    const deregistered: string[] = [];
    for (const arn of arns) {
      if (familyOf(arn) !== family || arn === live) continue; // wrong family, or protected live
      await clients.ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition: arn }));
      deregistered.push(arn);
    }
    results.push({ family, kept: [], deregistered });
  }
  return results;
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm test -- tests/ecs-deploy.test.ts 2>&1 | tail -20`
Expected: PASS — new cases green; existing `previousBackendRevision`/`pruneDeployTaskDefinitions` cases still green.

- [ ] **Step 7: Run the full suite + typecheck**

Run: `npm run test:typecheck && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" | tail -3`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/aws/ecs.ts tests/ecs-deploy.test.ts
git commit -m "feat(ecs): active-revision rows + explicit-ARN deregister for Phase 3

Export listActiveFamilyArns; add activeBackendRevisions (newest-first rows
with live flag, image sha, registeredAt; degrades a row on describe failure)
and deregisterTaskDefinitions (deregisters exactly the given ARNs, grouped
per family, never the live revision even if passed)."
```

---

### Task 4: Rollback adoption — single-select picker

**Files:**
- Modify: `src/commands/rollback.ts` (add the row-mapping helper + an interactive picker entry), `src/index.ts` (`rollback` case gates on `interactiveTty`)
- Test: `tests/rollback-rows.test.ts` (new — pure row mapping)

**Interfaces:**
- Consumes: Task 1 `PickerRow`; Task 2 `runListPicker`, `PickerResult`; Task 3 `activeBackendRevisions`, `RevisionRow`; existing `rollbackBackend`, `liveTaskDef`, `rollService`, `waitServiceStable`, `recordAudit`, `shortArn`, `relativeAge`.
- Produces:
  - `export function rollbackPickerRows(revs: RevisionRow[], nowMs: number): PickerRow[]` (pure; live row locked, newest non-live pre-selected, badges = LIVE / sha / age)
  - `export async function rollbackBackendInteractive(clients: AwsClients, env: EnvConfig): Promise<void>` (mounts the picker, then runs the target-specific rollback)

- [ ] **Step 1: Write the failing test (pure row mapping)**

Create `tests/rollback-rows.test.ts`:

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rollbackPickerRows } from '../src/commands/rollback.js';
import type { RevisionRow } from '../src/aws/ecs.js';

const NOW = new Date('2026-07-05T00:00:00Z').getTime();
const rev = (revision: number, isLive: boolean, imageSha: string | null, registeredAt: string | null): RevisionRow => ({
  arn: `arn:.../fam:${revision}`, revision, isLive, imageSha, registeredAt,
});

describe('rollbackPickerRows', () => {
  const revs = [
    rev(43, true, 'aaaaaaa', '2026-07-04T00:00:00Z'),
    rev(42, false, 'bbbbbbb', '2026-07-03T00:00:00Z'),
    rev(41, false, null, null),
  ];
  const rows = rollbackPickerRows(revs, NOW);

  it('locks the live row and never pre-selects it', () => {
    const live = rows.find((r) => r.id === 'arn:.../fam:43')!;
    assert.equal(live.selectable, false);
    assert.equal(live.selected, false);
    assert.equal(live.badges.includes('LIVE'), true);
  });

  it('pre-selects the newest NON-live row (the default target)', () => {
    assert.equal(rows.find((r) => r.id === 'arn:.../fam:42')!.selected, true);
    assert.equal(rows.find((r) => r.id === 'arn:.../fam:41')!.selected, false);
  });

  it('shows sha + relative age badges, and — when data is missing', () => {
    const r42 = rows.find((r) => r.id === 'arn:.../fam:42')!;
    assert.equal(r42.label, 'rev 42');
    assert.equal(r42.badges.includes('bbbbbbb'), true);
    const r41 = rows.find((r) => r.id === 'arn:.../fam:41')!;
    assert.equal(r41.badges.includes('—'), true); // missing sha rendered as —
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/rollback-rows.test.ts 2>&1 | tail -15`
Expected: FAIL — `rollbackPickerRows` is not exported.

- [ ] **Step 3: Add the row mapping + interactive entry to `rollback.ts`**

In `src/commands/rollback.ts`, add imports and two exports. Add to the import block:
```ts
import {
  liveTaskDef,
  previousBackendRevision,
  rollService,
  waitServiceStable,
  activeBackendRevisions,
  type RevisionRow,
} from '../aws/ecs.js';
import { relativeAge } from '../ui/dashboard/snapshot-diff.js';
import { runListPicker } from '../ui/list-picker/run.js';
import type { PickerRow } from '../ui/list-picker/list-picker-state.js';
```

Add the pure mapper:
```ts
/** Map ACTIVE backend revisions to picker rows: the live row is locked (you
 *  cannot roll back to what is already live), the newest NON-live row is the
 *  pre-selected default target, and each row shows LIVE / sha / age badges. */
export function rollbackPickerRows(revs: RevisionRow[], nowMs: number): PickerRow[] {
  const firstNonLive = revs.find((r) => !r.isLive)?.arn;
  return revs.map((r) => ({
    id: r.arn,
    label: `rev ${r.revision}`,
    badges: [
      ...(r.isLive ? ['LIVE'] : []),
      r.imageSha ?? '—',
      r.registeredAt ? relativeAge(r.registeredAt, nowMs) : '—',
    ],
    selectable: !r.isLive,
    selected: r.arn === firstNonLive,
  }));
}
```

Add the interactive entry (uses `Date.now()` here — this is the effectful command layer, allowed; the pure mapper takes `nowMs` so tests stay deterministic):
```ts
const FORWARD_ONLY_NOTE =
  'DB is forward-only — the target must be schema-compatible with the ' +
  'already-migrated DB. UCT does not roll back the DB.';

/** Interactive rollback: pick ANY ACTIVE backend revision from a navigable
 *  list, then run the SAME confirm + roll + verify + audit as rollbackBackend. */
export async function rollbackBackendInteractive(
  clients: AwsClients,
  env: EnvConfig,
): Promise<void> {
  const revs = await activeBackendRevisions(clients, env);
  if (!revs.some((r) => !r.isLive)) {
    p.log.error('No previous ACTIVE revision to roll back to.');
    process.exitCode = 1;
    return;
  }
  const picked = await runListPicker({
    title: `Rollback → ${env.label} backend`,
    rows: rollbackPickerRows(revs, Date.now()),
    mode: 'single',
    note: FORWARD_ONLY_NOTE,
  });
  if (!picked.confirmed || picked.ids.length === 0) {
    p.cancel('Rollback cancelled.');
    return;
  }
  const target = picked.ids[0];
  const live = revs.find((r) => r.isLive)?.arn ?? (await liveTaskDef(clients, env));
  await rollToTarget(clients, env, live, target);
}
```

Refactor the mutation half of `rollbackBackend` into a shared `rollToTarget` so both entries reuse it (DRY — the confirm + roll + verify + audit is identical). Replace the body of `rollbackBackend` from the confirm gate onward, and add `rollToTarget`:

```ts
export async function rollbackBackend(
  clients: AwsClients,
  env: EnvConfig,
  assumeYes = false,
): Promise<void> {
  const live = await liveTaskDef(clients, env);
  const prev = await previousBackendRevision(clients, env, live);
  if (!prev) {
    p.log.error('No previous ACTIVE revision to roll back to.');
    process.exitCode = 1;
    return;
  }
  if (!assumeYes) {
    const go = await p.confirm({
      message: `Roll ${env.label} backend from ${shortArn(live)} → ${shortArn(prev)}?`,
      initialValue: false,
    });
    if (p.isCancel(go) || !go) {
      p.cancel('Rollback cancelled.');
      return;
    }
  }
  await rollAndVerify(clients, env, live, prev);
}

/** Confirm (unless already gated by the picker), then roll + verify + audit. */
async function rollToTarget(
  clients: AwsClients,
  env: EnvConfig,
  live: string,
  target: string,
): Promise<void> {
  const go = await p.confirm({
    message: `Roll ${env.label} backend from ${shortArn(live)} → ${shortArn(target)}?`,
    initialValue: false,
  });
  if (p.isCancel(go) || !go) {
    p.cancel('Rollback cancelled.');
    return;
  }
  await rollAndVerify(clients, env, live, target);
}

/** The shared roll + wait + verify + audit (identical for both entry points). */
async function rollAndVerify(
  clients: AwsClients,
  env: EnvConfig,
  live: string,
  target: string,
): Promise<void> {
  const s = p.spinner();
  s.start(`Rolling back to ${shortArn(target)}`);
  let verified: boolean;
  try {
    await rollService(clients, env, target);
    await waitServiceStable(clients, env);
    verified = (await liveTaskDef(clients, env)) === target;
  } catch {
    verified = false;
  }
  recordAudit({
    env: env.key,
    action: 'rollback',
    ok: verified,
    preDeployLive: live,
    rolledBackTo: target,
    detail: verified ? 'revert verified' : 'revert did NOT verify',
  });
  if (verified) {
    s.stop(`Rolled back to ${shortArn(target)} ✔`);
  } else {
    s.stop(`Rollback to ${shortArn(target)} did NOT verify — check the service state now.`, 1);
    process.exitCode = 1;
  }
}
```

Note: the picker already IS the confirm surface, but the spec requires the existing confirm gate to be preserved — so `rollToTarget` keeps the `p.confirm` after the pick (a two-step "choose then confirm"). This preserves the exact gate; if the double-confirm feels heavy in TTY review, it is a one-line change to drop the picker's, not the plan's concern here.

- [ ] **Step 4: Run the row-mapping test**

Run: `npm test -- tests/rollback-rows.test.ts 2>&1 | tail -15`
Expected: PASS.

- [ ] **Step 5: Wire the interactive gate in `index.ts`**

In `src/index.ts`, the `rollback` case (lines 128-134). Add the import at the top with the other command imports:
```ts
import { rollbackBackend, rollbackBackendInteractive } from './commands/rollback.js';
```
Replace the `rollback` case body:
```ts
    case 'rollback': {
      if (ctx.opts.dryRun) {
        await rollbackDryRun(clients, env);
        break;
      }
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      if (interactiveTty) await rollbackBackendInteractive(clients, env);
      else await rollbackBackend(clients, env, assumeYes);
      break;
    }
```

- [ ] **Step 6: Typecheck, lint, full suite**

Run: `npm run test:typecheck && npm run lint && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" | tail -3`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/commands/rollback.ts src/index.ts tests/rollback-rows.test.ts
git commit -m "feat(rollback): interactive single-select revision picker (Phase 3)

Interactive uct rollback opens a navigable list of ACTIVE backend revisions
(live flagged + locked, newest non-live pre-selected, sha + age badges) with
a forward-only footer note; picking any revision runs the SAME confirm +
roll + verify + audit. Command-mode/--ci/--dry-run keep today's one-step
previousBackendRevision path. Pure row mapping unit-tested."
```

---

### Task 5: Prune adoption — multi-select deselect-to-rescue

**Files:**
- Modify: `src/commands/prune.ts` (add row-mapping helper + interactive picker entry), `src/index.ts` (`prune` case gates on `interactiveTty`)
- Test: `tests/prune-rows.test.ts` (new — pure row mapping)

**Interfaces:**
- Consumes: Task 1 `PickerRow`; Task 2 `runListPicker`; Task 3 `deregisterTaskDefinitions`; existing `pruneCandidates`, `pruneDeployTaskDefinitions`, `liveTaskDef`, `FamilyPrunePlan`, `recordAudit`.
- Produces:
  - `export function prunePickerRows(plans: FamilyPrunePlan[], liveArn: string): PickerRow[]` (pure; doomed rows selectable+pre-selected, kept rows locked with KEPT, live row locked with LIVE)
  - `export async function pruneTaskDefinitionsInteractive(clients: AwsClients, env: EnvConfig, keep: number): Promise<void>`

- [ ] **Step 1: Write the failing test (pure row mapping)**

Create `tests/prune-rows.test.ts`:

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { prunePickerRows } from '../src/commands/prune.js';
import type { FamilyPrunePlan } from '../src/aws/ecs.js';

const plans: FamilyPrunePlan[] = [
  { family: 'backend', kept: ['b:43', 'b:42'], wouldDeregister: ['b:41', 'b:40'] },
  { family: 'flyway', kept: ['f:9'], wouldDeregister: ['f:8'] },
];
const rows = prunePickerRows(plans, 'b:43'); // b:43 is live

describe('prunePickerRows', () => {
  it('pre-checks the doomed rows and makes them selectable (deselect to rescue)', () => {
    for (const id of ['b:41', 'b:40', 'f:8']) {
      const r = rows.find((x) => x.id === id)!;
      assert.equal(r.selectable, true, id);
      assert.equal(r.selected, true, id);
    }
  });

  it('locks the kept rows with a KEPT badge and never selects them', () => {
    const r42 = rows.find((x) => x.id === 'b:42')!;
    assert.equal(r42.selectable, false);
    assert.equal(r42.selected, false);
    assert.equal(r42.badges.includes('KEPT'), true);
  });

  it('locks the live row with a LIVE badge', () => {
    const live = rows.find((x) => x.id === 'b:43')!;
    assert.equal(live.selectable, false);
    assert.equal(live.badges.includes('LIVE'), true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/prune-rows.test.ts 2>&1 | tail -15`
Expected: FAIL — `prunePickerRows` is not exported.

- [ ] **Step 3: Add the row mapping + interactive entry to `prune.ts`**

In `src/commands/prune.ts`, add imports:
```ts
import {
  pruneDeployTaskDefinitions,
  pruneCandidates,
  deregisterTaskDefinitions,
  liveTaskDef,
  type FamilyPrunePlan,
} from '../aws/ecs.js';
import { runListPicker } from '../ui/list-picker/run.js';
import type { PickerRow } from '../ui/list-picker/list-picker-state.js';
```

Add the pure mapper and the interactive entry:
```ts
/** Map prune plans to picker rows: doomed revisions are pre-checked and
 *  selectable (Space deselects to RESCUE); kept revisions are locked with a
 *  KEPT badge; the live revision is locked with a LIVE badge. Shown per family,
 *  kept rows first for context, then the doomed rows. */
export function prunePickerRows(plans: FamilyPrunePlan[], liveArn: string): PickerRow[] {
  const rows: PickerRow[] = [];
  for (const plan of plans) {
    for (const arn of plan.kept) {
      rows.push({
        id: arn,
        label: shortRev(arn),
        badges: [arn === liveArn ? 'LIVE' : 'KEPT'],
        selectable: false,
        selected: false,
      });
    }
    for (const arn of plan.wouldDeregister) {
      rows.push({ id: arn, label: shortRev(arn), badges: [plan.family], selectable: true, selected: true });
    }
  }
  return rows;
}

/** `family:revision` → `rev N` for display. */
function shortRev(arn: string): string {
  return `rev ${arn.slice(arn.lastIndexOf(':') + 1)}`;
}

/** Interactive prune: review the computed stale set, deselect any to rescue,
 *  Enter deregisters exactly the still-selected set. Same confirm + audit. */
export async function pruneTaskDefinitionsInteractive(
  clients: AwsClients,
  env: EnvConfig,
  keep: number,
): Promise<void> {
  if (!Number.isInteger(keep) || keep < 2) {
    throw new Error(`--keep must be an integer >= 2; got ${keep}`);
  }
  const plans = await pruneCandidates(clients, env, keep);
  if (!plans.some((pl) => pl.wouldDeregister.length > 0)) {
    p.log.info(`Nothing to prune; already within the newest ${keep} per family.`);
    return;
  }
  const live = await liveTaskDef(clients, env);
  const picked = await runListPicker({
    title: `Prune → ${env.label} task-def revisions`,
    rows: prunePickerRows(plans, live),
    mode: 'multi',
  });
  if (!picked.confirmed) {
    p.cancel('Prune cancelled.');
    return;
  }
  if (picked.ids.length === 0) {
    p.log.info('Nothing selected — no revisions deregistered.');
    return;
  }
  const go = await p.confirm({
    message: `Deregister ${picked.ids.length} selected ${env.label} revision(s)?`,
    initialValue: false,
  });
  if (p.isCancel(go) || !go) {
    p.cancel('Prune cancelled.');
    return;
  }
  const s = p.spinner();
  s.start(`Deregistering ${picked.ids.length} revision(s)`);
  let results;
  try {
    results = await deregisterTaskDefinitions(clients, env, picked.ids);
  } catch (e) {
    s.stop(`Prune failed: ${(e as Error).message}`, 1);
    recordAudit({ env: env.key, action: 'prune', ok: false, detail: `interactive; failed: ${(e as Error).message}` });
    throw e;
  }
  const total = results.reduce((sum, r) => sum + r.deregistered.length, 0);
  recordAudit({
    env: env.key,
    action: 'prune',
    ok: true,
    detail: `interactive; deregistered ${total} (${results.map((r) => `${r.family}:${r.deregistered.length}`).join(', ')})`,
  });
  s.stop(`Deregistered ${total} revision(s) ✔`);
}
```

(Keep the existing `pruneTaskDefinitions` untouched for command-mode/`--ci`/`--dry-run`.)

- [ ] **Step 4: Run the row-mapping test**

Run: `npm test -- tests/prune-rows.test.ts 2>&1 | tail -15`
Expected: PASS.

- [ ] **Step 5: Wire the interactive gate in `index.ts`**

Add the import:
```ts
import { pruneTaskDefinitions, pruneTaskDefinitionsInteractive } from './commands/prune.js';
```
Replace the `prune` case body:
```ts
    case 'prune': {
      if (ctx.opts.dryRun) {
        await pruneDryRun(clients, env, pruneKeep);
        break;
      }
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      if (interactiveTty) await pruneTaskDefinitionsInteractive(clients, env, pruneKeep);
      else await pruneTaskDefinitions(clients, env, pruneKeep, assumeYes);
      break;
    }
```

- [ ] **Step 6: Typecheck, lint, full suite**

Run: `npm run test:typecheck && npm run lint && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)" | tail -3`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/commands/prune.ts src/index.ts tests/prune-rows.test.ts
git commit -m "feat(prune): interactive multi-select deselect-to-rescue picker (Phase 3)

Interactive uct prune opens a multi-select list: the computed stale set is
pre-checked, Space deselects a row to rescue it, kept + live revisions are
shown locked (KEPT/LIVE), Enter deregisters exactly the still-selected set
via deregisterTaskDefinitions. Command-mode/--ci/--dry-run keep the
keep-window pruneDeployTaskDefinitions path. Pure row mapping unit-tested."
```

---

### Task 6: Manual TTY verification + docs

**Files:**
- Modify: `docs/TUI-ROADMAP.md` (Phase 3 → shipped), `docs/HOW-TO-USE.md` (interactive rollback/prune nav)
- No code.

- [ ] **Step 1: Manual TTY verification (record results)**

Run `npm run dev` in a real terminal and, against a non-production env, exercise:
- **Rollback:** menu → Rollback → the list appears with ↑↓ navigation, the live row is dimmed/locked and flagged LIVE, the newest non-live row is pre-selected, sha + age badges render, the forward-only note shows in the footer, HelpBar reads `[↑↓] Move · [Enter] Confirm · [Esc] Back`. Esc returns to the menu with no change. Enter → the existing confirm → cancel it (do not actually roll a real service unless intended).
- **Prune:** menu → Prune → multi-select list, doomed rows pre-checked `[x]`, kept/live rows locked `[·]` with KEPT/LIVE, Space toggles a doomed row off, HelpBar reads `[↑↓] Move · [Space] Select · [Enter] Confirm · [Esc] Back`. Esc returns with no change. Deselect all → Enter → "nothing selected" no-op.
- **Command mode unchanged:** `uct rollback --ci` / `uct prune --ci --keep 5` and `--dry-run` variants print exactly today's output (no picker).

Record pass/fail notes in the PR description.

- [ ] **Step 2: Update `docs/TUI-ROADMAP.md`**

Change the Phase 3 heading from `⏳ not started` to `✅ shipped` and add a short "Landed as designed" note: the reusable `src/ui/list-picker/` (pure reducer + `.tsx` + run.ts), `uct rollback` now selects ANY ACTIVE revision (was previous-only), `uct prune` is deselect-to-rescue, command-mode unchanged. Reference the spec path.

- [ ] **Step 3: Update `docs/HOW-TO-USE.md`**

Add a short subsection under the interactive-mode docs describing the new rollback/prune list navigation (arrows to move, Space to deselect in prune, Enter to confirm, Esc to back out) and that scripted/`--ci` usage is unchanged.

- [ ] **Step 4: Commit**

```bash
git add docs/TUI-ROADMAP.md docs/HOW-TO-USE.md
git commit -m "docs: mark TUI Phase 3 shipped; document interactive rollback/prune nav"
```

---

## Self-Review

**1. Spec coverage:**
- Generic reusable picker (reducer + .tsx + run.ts) → Tasks 1, 2. ✓
- single + multi modes, locked rows → Task 1 reducer + tests. ✓
- Rollback: any ACTIVE revision, enriched rows, forward-only note, live locked, existing gate → Tasks 3 (`activeBackendRevisions`) + 4. ✓
- Prune: doomed pre-checked, deselect-to-rescue, kept/live locked, lean rows, explicit-ARN deregister, existing gate/audit → Tasks 3 (`deregisterTaskDefinitions`) + 5. ✓
- `interactiveTty` gate; command-mode/`--ci`/`--dry-run` unchanged → Tasks 4, 5 (index.ts). ✓
- UCT-12 (no .tsx in tests; pure logic tested; manual TTY) → Tasks 1/3/4/5 pure tests, Task 2 + Task 6 manual. ✓
- Degenerate lists don't mount; Esc/rescue-all no-op; unmount-before-resolve; live-revision protection → Tasks 2 (run.ts), 4, 5, 3 (`deregisterTaskDefinitions` live guard). ✓
- Docs (roadmap, how-to-use) → Task 6. ✓

**2. Placeholder scan:** No TBD/TODO; every code step shows complete code and every test step shows assertions. The one deviation from the spec (spec said `registeredAt: Date | null`; plan uses `string | null` to match `relativeAge`'s ISO-string signature and keep mapping pure) is called out explicitly in Task 3's Interfaces note.

**3. Type consistency:**
- `PickerRow`/`PickerMode`/`PickerState`/`PickerEvent` — defined Task 1, consumed by Tasks 2/4/5 with identical shapes. ✓
- `runListPicker(config): Promise<PickerResult>`, `PickerResult = {confirmed:true,ids} | {confirmed:false}` — defined Task 2, consumed Tasks 4/5 (both read `picked.confirmed`/`picked.ids`). ✓
- `RevisionRow { arn; revision; isLive; imageSha; registeredAt }` — defined Task 3, consumed Task 4 (`rollbackPickerRows`) and its test. ✓
- `activeBackendRevisions`, `deregisterTaskDefinitions`, exported `listActiveFamilyArns` — defined Task 3, consumed Tasks 4/5. ✓
- `FamilyPrunePlan` — existing (ecs.ts:528), consumed Task 5. ✓
- `rollbackPickerRows(revs, nowMs)` / `prunePickerRows(plans, liveArn)` — defined + tested in Tasks 4/5. ✓
- `relativeAge(isoStart, nowMs)` — existing signature matched by Task 4. ✓

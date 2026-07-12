/**
 * File: cli/src/ui/list-picker/list-picker-state.ts
 * Purpose: Pure state + reducer for the reusable Ink list-picker (Phase 3).
 *   All cursor/selection/clamp logic lives here so the render layer stays thin
 *   and this can be unit-tested without Ink or a TTY (UCT-12). Consumed by the
 *   render layer and commands (rollback, prune) in Phase 3. Enter/Esc are NOT
 *   events here — they terminate the picker and are handled in run.ts.
 * Consumers: cli/src/commands/artifact-rows.ts, cli/src/commands/prune.ts, cli/src/commands/rollback.ts, cli/src/ui/list-picker/ListPicker.tsx, cli/src/ui/list-picker/run.ts, cli/src/ui/shell/BuildTargetsScreen.tsx, cli/src/ui/shell/DeployPlanScreen.tsx, cli/src/ui/shell/EnvScreen.tsx, cli/src/ui/shell/MenuScreen.tsx, cli/src/ui/shell/SourceRefScreen.tsx, cli/src/ui/shell/picker-list.tsx, cli/src/ui/shell/selection-constants.ts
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

/** Single-select follows the cursor: the cursor row (if selectable) becomes
 *  the sole selection, so the on-screen radio always marks what Enter will
 *  confirm. A locked cursor row leaves nothing selected. No-op in multi mode. */
function syncSingleSelection(rows: PickerRow[], cursor: number, mode: PickerMode): PickerRow[] {
  if (mode !== 'single') return rows;
  return rows.map((row, i) => {
    if (!row.selectable) return row; // locked rows untouched
    const selected = i === cursor;
    return row.selected === selected ? row : { ...row, selected };
  });
}

export function initialPickerState(rows: PickerRow[], mode: PickerMode): PickerState {
  const preselected = rows.findIndex((r) => r.selected && r.selectable);
  const cursor = mode === 'single' && preselected >= 0 ? preselected : 0;
  return { rows: syncSingleSelection(rows, cursor, mode), cursor, mode };
}

export function reducePicker(state: PickerState, event: PickerEvent): PickerState {
  switch (event.kind) {
    case 'moveUp': {
      const cursor = Math.max(0, state.cursor - 1);
      return { ...state, cursor, rows: syncSingleSelection(state.rows, cursor, state.mode) };
    }
    case 'moveDown': {
      const cursor = Math.min(state.rows.length - 1, state.cursor + 1);
      return { ...state, cursor, rows: syncSingleSelection(state.rows, cursor, state.mode) };
    }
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

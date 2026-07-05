/**
 * File: src/ui/list-picker/list-picker-state.ts
 * Purpose: Pure state + reducer for the reusable Ink list-picker (Phase 3).
 *   All cursor/selection/clamp logic lives here so the render layer stays thin
 *   and this can be unit-tested without Ink or a TTY (UCT-12). Consumed by the
 *   render layer and commands (rollback, prune) in Phase 3. Enter/Esc are NOT
 *   events here — they terminate the picker and are handled in run.ts.
 * Consumers: ui/list-picker/ListPicker.tsx, ui/list-picker/run.ts,
 *   commands/rollback.ts, commands/prune.ts, tests.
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

/** The ids Enter confirms. In 'single' mode this is the CURSOR row (if it is
 *  selectable) — the operator confirms what they navigated to, not a stale
 *  pre-selection; a locked cursor row yields none. In 'multi' mode it is the
 *  full checked set (`selectedIds`). */
export function confirmedIds(state: PickerState): string[] {
  if (state.mode === 'single') {
    const row = cursorRow(state);
    return row && row.selectable ? [row.id] : [];
  }
  return selectedIds(state);
}

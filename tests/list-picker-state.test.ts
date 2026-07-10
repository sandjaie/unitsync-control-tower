import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  initialPickerState,
  reducePicker,
  selectedIds,
  cursorRow,
  type PickerRow,
  type PickerEvent,
} from '../cli/src/ui/list-picker/list-picker-state.js';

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

  it('toggle on the (auto-selected) cursor row deselects it', () => {
    // initialPickerState with no pre-selection defaults cursor to 0 and syncs 'a' selected.
    const s = run(rs, 'single', [{ kind: 'toggle' }]);
    assert.deepEqual(selectedIds(s), []);
  });

  it('moveDown syncs selection onto the new cursor, so toggling it deselects (radio-consistent)', () => {
    // cursor starts at 'a' (auto-selected); moveDown follows selection onto 'b' (a cleared);
    // toggling the now-selected cursor row 'b' flips it off — nothing selected, matching an empty radio.
    const s = run(rs, 'single', [{ kind: 'moveDown' }, { kind: 'toggle' }]);
    assert.deepEqual(selectedIds(s), []);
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

  it('moveUp/moveDown do not change selection', () => {
    const pre = rows([['a', true, true], ['b', true, false], ['c', true, false]]);
    const s = run(pre, 'multi', [{ kind: 'moveDown' }, { kind: 'moveDown' }, { kind: 'moveUp' }]);
    assert.deepEqual(selectedIds(s), ['a']); // unchanged by cursor movement
  });
});

describe('single-select follows the cursor (radio matches Enter target)', () => {
  it('initialPickerState puts the cursor on the pre-selected row', () => {
    const pre = rows([['a', true, false], ['b', true, true], ['c', true, false]]); // b pre-selected
    const s = initialPickerState(pre, 'single');
    assert.equal(s.cursor, 1);
    assert.deepEqual(selectedIds(s), ['b']);
  });

  it('after moveDown onto a selectable row, selectedIds is exactly the new cursor row', () => {
    const pre = rows([['a', true, false], ['b', true, true], ['c', true, false]]); // b pre-selected
    const s = run(pre, 'single', [{ kind: 'moveDown' }]); // cursor -> c
    assert.deepEqual(selectedIds(s), [cursorRow(s)?.id]);
    assert.deepEqual(selectedIds(s), ['c']);
  });

  it('cursor moving onto a locked row clears selection (empty radio, Enter would cancel)', () => {
    const locked = rows([['a', false, false], ['b', true, true]]); // a locked, b selectable+pre-selected
    // Start cursor lands on pre-selected 'b' per initialPickerState; moveUp clamps back to 'a' (locked).
    const initial = initialPickerState(locked, 'single');
    assert.equal(initial.cursor, 1); // lands on pre-selected 'b'
    const moved = reducePicker(initial, { kind: 'moveUp' }); // cursor -> locked 'a'
    assert.equal(cursorRow(moved)?.id, 'a');
    assert.deepEqual(selectedIds(moved), []); // nothing selected — matches empty radio
  });

  it('multi mode is unchanged: initialPickerState cursor stays 0 regardless of pre-selection', () => {
    const pre = rows([['a', true, false], ['b', true, true], ['c', true, false]]);
    const s = initialPickerState(pre, 'multi');
    assert.equal(s.cursor, 0);
    assert.deepEqual(selectedIds(s), ['b']); // pre-selection preserved, untouched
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

  it("a locked row's selected never changes under single-mode cursor-follows moves", () => {
    const locked = rows([['a', true, false], ['b', false, true], ['c', true, false]]);
    const s = run(locked, 'single', [{ kind: 'moveDown' }, { kind: 'moveDown' }, { kind: 'moveUp' }]);
    const byId = Object.fromEntries(s.rows.map((r) => [r.id, r.selected]));
    assert.equal(byId.b, true); // locked row's selected flag untouched by syncSingleSelection
  });
});

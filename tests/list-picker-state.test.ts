import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  initialPickerState,
  reducePicker,
  selectedIds,
  cursorRow,
  confirmedIds,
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

describe('confirmedIds', () => {
  it('single mode confirms the CURSOR row, even when a different row is pre-selected', () => {
    const pre = rows([['a', true, false], ['b', true, true], ['c', true, false]]); // b pre-selected
    const s = run(pre, 'single', [{ kind: 'moveDown' }, { kind: 'moveDown' }]); // cursor -> c, no toggle
    assert.deepEqual(confirmedIds(s), ['c']);
  });

  it('single mode returns [] when the cursor rests on a locked row', () => {
    const locked = rows([['a', true, false], ['b', false, false], ['c', true, false]]);
    const s = run(locked, 'single', [{ kind: 'moveDown' }]); // cursor -> locked 'b'
    assert.deepEqual(confirmedIds(s), []);
  });

  it('multi mode returns the full selected set (same as selectedIds)', () => {
    const rs = rows([['a', true, false], ['b', true, false], ['c', true, false]]);
    const s = run(rs, 'multi', [{ kind: 'toggle' }, { kind: 'moveDown' }, { kind: 'moveDown' }, { kind: 'toggle' }]);
    assert.deepEqual(confirmedIds(s), selectedIds(s));
    assert.deepEqual(confirmedIds(s), ['a', 'c']);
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

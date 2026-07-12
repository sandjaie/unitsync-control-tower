import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatHints, HINT } from '../cli/src/ui/help-bar.js';

describe('formatHints', () => {
  it('renders each hint as [keys] label, joined by a middot', () => {
    assert.equal(formatHints([HINT.back]), '[Esc] Back');
    assert.equal(
      formatHints([HINT.move, HINT.select, HINT.confirm, HINT.back]),
      '[↑↓] Move · [Space] Select · [Enter] Confirm · [Esc] Back',
    );
  });

  it('is empty for no hints', () => {
    assert.equal(formatHints([]), '');
  });

  it('exposes the canonical vocabulary so wording never drifts', () => {
    assert.deepEqual(HINT.back, { keys: 'Esc', label: 'Back' });
    assert.deepEqual(HINT.move, { keys: '↑↓', label: 'Move' });
    assert.deepEqual(HINT.select, { keys: 'Space', label: 'Select' });
    assert.deepEqual(HINT.open, { keys: 'Enter', label: 'Open' });
    assert.deepEqual(HINT.confirm, { keys: 'Enter', label: 'Confirm' });
  });
});

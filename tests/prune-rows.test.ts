import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { prunePickerRows } from '../cli/src/commands/prune.js';
import type { FamilyPrunePlan } from '../backend/src/aws/ecs.js';

const plans: FamilyPrunePlan[] = [
  { family: 'backend', kept: ['b:43', 'b:42'], wouldDeregister: ['b:41', 'b:40'] },
  { family: 'flyway', kept: ['f:9'], wouldDeregister: ['f:8'] },
];
const rows = prunePickerRows(plans, 'b:43'); // b:43 is live

describe('prunePickerRows', () => {
  it('orders rows per-family, kept then doomed, in the plans order', () => {
    assert.deepEqual(rows.map((r) => r.id), ['b:43', 'b:42', 'b:41', 'b:40', 'f:9', 'f:8']);
  });

  it('pre-checks the doomed rows and makes them selectable (deselect to rescue)', () => {
    for (const id of ['b:41', 'b:40', 'f:8']) {
      const r = rows.find((x) => x.id === id)!;
      assert.equal(r.selectable, true, id);
      assert.equal(r.selected, true, id);
    }
  });

  it("tags a doomed row's badge with its family name", () => {
    const b41 = rows.find((x) => x.id === 'b:41')!;
    assert.equal(b41.badges.includes('backend'), true);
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

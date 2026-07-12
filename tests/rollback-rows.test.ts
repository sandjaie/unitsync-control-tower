import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rollbackPickerRows } from '../cli/src/commands/rollback.js';
import type { RevisionRow } from '../backend/src/aws/ecs.js';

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
    assert.equal(r42.badges.includes('2d 0h'), true); // NOW - registeredAt = exactly 2 days
    const r41 = rows.find((r) => r.id === 'arn:.../fam:41')!;
    assert.equal(r41.badges.includes('—'), true); // missing sha rendered as —
  });
});

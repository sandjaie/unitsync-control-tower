import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeScroll, reduceScroll, visibleWindow, visibleLines, atBottom,
  type ScrollState,
} from '../cli/src/ui/shell/log-buffer.js';

function press(s: ScrollState, kinds: ('scrollUp' | 'scrollDown' | 'pageUp' | 'pageDown')[], linesLength: number, height: number): ScrollState {
  return kinds.reduce((acc, kind) => reduceScroll(acc, { kind }, linesLength, height), s);
}

describe('log-buffer', () => {
  it('follows the tail as lines arrive', () => {
    const lines = ['a', 'b', 'c', 'd', 'e'];
    const v = visibleWindow(lines, makeScroll(), 3);
    assert.deepEqual(visibleLines(v), ['c', 'd', 'e']);
    assert.equal(atBottom(v), true);
  });

  it('scrollUp stops following and reveals older lines', () => {
    const lines = ['a', 'b', 'c', 'd', 'e'];
    const s = press(makeScroll(), ['scrollUp'], lines.length, 3);
    const v = visibleWindow(lines, s, 3);
    assert.deepEqual(visibleLines(v), ['b', 'c', 'd']);
    assert.equal(v.follow, false);
  });

  it('scrolling back to the bottom re-enables follow', () => {
    const lines = ['a', 'b', 'c', 'd', 'e'];
    const s = press(makeScroll(), ['scrollUp', 'scrollDown'], lines.length, 3);
    const v = visibleWindow(lines, s, 3);
    assert.equal(v.follow, true);
    assert.equal(atBottom(v), true);
  });

  it('scrollUp clamps at the top', () => {
    const lines = ['a', 'b', 'c', 'd'];
    const s = press(makeScroll(), Array<'scrollUp'>(10).fill('scrollUp'), lines.length, 3);
    const v = visibleWindow(lines, s, 3);
    assert.deepEqual(visibleLines(v), ['a', 'b', 'c']);
  });

  it('pageUp/pageDown move by a full page (height), not by 1', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line-${i}`);
    let s = press(makeScroll(), ['pageUp'], lines.length, 3); // bottom=17, 17-3=14
    assert.equal(s.offset, 14);
    assert.deepEqual(visibleLines(visibleWindow(lines, s, 3)), ['line-14', 'line-15', 'line-16']);

    s = press(s, ['pageDown'], lines.length, 3); // 14 + 3 = 17 (back to bottom)
    assert.equal(s.offset, 17);
    assert.equal(atBottom(visibleWindow(lines, s, 3)), true);
  });

  it('renders correctly against an externally-capped lines array (log-buffer no longer owns capping — deploy-state.ts does)', () => {
    const CAP = 500;
    const texts = Array.from({ length: CAP + 50 }, (_, i) => `line-${i}`);
    const capped = texts.slice(-CAP); // caller-side cap, mirroring deploy-state.ts's slice(-LOG_LINES_MAX)
    const v = visibleWindow(capped, makeScroll(), 3);
    // oldest 50 dropped by the CALLER; tail still visible
    assert.deepEqual(visibleLines(v), [`line-${CAP + 47}`, `line-${CAP + 48}`, `line-${CAP + 49}`]);
  });

  it('follow shows the true tail even when the source array is front-capped at 500 (regression: UCT-14 freeze past 500 lines)', () => {
    // Simulates deploy-state.ts's `[...logLines, line].slice(-LOG_LINES_MAX)`:
    // the array's .length pins at 500 forever once capped, dropping the
    // oldest line per new arrival. The OLD DeployView wiring diff-fed by
    // `state.logLines.slice(fedCount.current)` where fedCount also pinned at
    // 500 — so slice(500) on a length-500 array is `[]` forever, freezing the
    // viewport on the first 500 lines while `follow` stayed true. This test
    // proves the pure scroll math instead derives the window straight from
    // the current (already-capped) array each call, so it tracks the tail
    // for any number of lines fed past the cap.
    const CAP = 500;
    let capped: string[] = [];
    for (let i = 0; i < CAP + 250; i++) {
      capped = [...capped, `line-${i}`].slice(-CAP);
    }
    assert.equal(capped.length, CAP); // sanity: still capped, not still growing
    assert.equal(capped[0], `line-${250}`); // oldest 250 dropped

    const v = visibleWindow(capped, makeScroll(), 8);
    assert.equal(v.follow, true);
    // Must show the LATEST lines (the tail of the capped array), not be
    // frozen at the first 500 lines fed (which the old bug would show as
    // lines 492-499 forever, never reaching line-749).
    assert.deepEqual(visibleLines(v), [
      'line-742', 'line-743', 'line-744', 'line-745',
      'line-746', 'line-747', 'line-748', 'line-749',
    ]);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeViewport, reduceLog, visibleLines, atBottom, LOG_MAX,
  type LogViewport,
} from '../src/ui/shell/log-buffer.js';

function feed(v: LogViewport, texts: string[]): LogViewport {
  return texts.reduce((acc, text) => reduceLog(acc, { kind: 'line', text }), v);
}

describe('log-buffer', () => {
  it('follows the tail as lines arrive', () => {
    const v = feed(makeViewport(3), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(visibleLines(v), ['c', 'd', 'e']);
    assert.equal(atBottom(v), true);
  });

  it('scrollUp stops following and reveals older lines', () => {
    let v = feed(makeViewport(3), ['a', 'b', 'c', 'd', 'e']);
    v = reduceLog(v, { kind: 'scrollUp' });
    assert.deepEqual(visibleLines(v), ['b', 'c', 'd']);
    assert.equal(v.follow, false);
  });

  it('scrolling back to the bottom re-enables follow', () => {
    let v = feed(makeViewport(3), ['a', 'b', 'c', 'd', 'e']);
    v = reduceLog(v, { kind: 'scrollUp' });
    v = reduceLog(v, { kind: 'scrollDown' });
    assert.equal(v.follow, true);
    assert.equal(atBottom(v), true);
  });

  it('scrollUp clamps at the top', () => {
    let v = feed(makeViewport(3), ['a', 'b', 'c', 'd']);
    for (let i = 0; i < 10; i++) v = reduceLog(v, { kind: 'scrollUp' });
    assert.deepEqual(visibleLines(v), ['a', 'b', 'c']);
  });

  it('pageUp/pageDown move by a full page (height), not by 1', () => {
    const texts = Array.from({ length: 20 }, (_, i) => `line-${i}`);
    let v = feed(makeViewport(3), texts); // offset at bottom = 17
    v = reduceLog(v, { kind: 'pageUp' }); // 17 - 3 = 14
    assert.equal(v.offset, 14);
    assert.deepEqual(visibleLines(v), ['line-14', 'line-15', 'line-16']);

    v = reduceLog(v, { kind: 'pageDown' }); // 14 + 3 = 17 (back to bottom)
    assert.equal(v.offset, 17);
    assert.equal(atBottom(v), true);
  });

  it('caps the buffer at LOG_MAX, dropping oldest', () => {
    const texts = Array.from({ length: LOG_MAX + 50 }, (_, i) => `line-${i}`);
    const v = feed(makeViewport(3), texts);
    // oldest 50 dropped; tail still visible
    assert.deepEqual(visibleLines(v), [`line-${LOG_MAX + 47}`, `line-${LOG_MAX + 48}`, `line-${LOG_MAX + 49}`]);
  });
});

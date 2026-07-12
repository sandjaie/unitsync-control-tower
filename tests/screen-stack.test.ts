// tests/screen-stack.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOT, topScreen, pushScreen, popScreen, replaceTop, atRoot, breadcrumb,
} from '../cli/src/ui/shell/screen-stack.js';

describe('screen-stack', () => {
  it('starts at the menu root', () => {
    assert.equal(topScreen(ROOT).kind, 'menu');
    assert.equal(atRoot(ROOT), true);
  });

  it('pushes and pops screens', () => {
    const s1 = pushScreen(ROOT, { kind: 'sourceRef', next: 'deploy' });
    assert.equal(topScreen(s1).kind, 'sourceRef');
    assert.equal(atRoot(s1), false);
    const s0 = popScreen(s1);
    assert.equal(topScreen(s0).kind, 'menu');
    assert.equal(atRoot(s0), true);
  });

  it('never pops below the root menu', () => {
    const popped = popScreen(ROOT);
    assert.equal(topScreen(popped).kind, 'menu');
    assert.deepEqual(popped.frames, ROOT.frames);
  });

  it('replaceTop swaps the top frame without growing the stack', () => {
    const s1 = pushScreen(ROOT, { kind: 'sourceRef', next: 'build' });
    const s2 = replaceTop(s1, { kind: 'buildTargets' });
    assert.equal(topScreen(s2).kind, 'buildTargets');
    assert.equal(s2.frames.length, s1.frames.length);
  });

  it('breadcrumb lists a label per frame, ending at the top', () => {
    const s = pushScreen(
      pushScreen(ROOT, { kind: 'sourceRef', next: 'deploy' }),
      { kind: 'env' },
    );
    assert.deepEqual(breadcrumb(s), ['Menu', 'Source', 'Environment']);
  });
});

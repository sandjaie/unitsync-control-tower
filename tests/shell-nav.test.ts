// tests/shell-nav.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, pushScreen } from '../src/ui/shell/screen-stack.js';
import { navIntent } from '../src/ui/shell/Shell.js';

describe('navIntent', () => {
  it('Esc at root requests quit (confirm), not immediate quit', () => {
    assert.equal(navIntent(ROOT, { escape: true }), 'quitRequest');
  });
  it('Esc off-root pops', () => {
    const s = pushScreen(ROOT, { kind: 'sourceRef', next: 'deploy' });
    assert.equal(navIntent(s, { escape: true }), 'pop');
    assert.equal(navIntent(s, { leftArrow: true }), 'pop');
  });
  it('other keys do nothing', () => {
    assert.equal(navIntent(ROOT, {}), 'none');
  });
});

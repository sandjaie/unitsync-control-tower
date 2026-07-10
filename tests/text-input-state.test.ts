// tests/text-input-state.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_TEXT, reduceTextInput, textIsValid,
} from '../cli/src/ui/shell/text-input-state.js';

describe('text-input-state', () => {
  it('appends characters', () => {
    let s = EMPTY_TEXT;
    for (const ch of 'v1.4.0') s = reduceTextInput(s, { kind: 'char', ch });
    assert.equal(s.value, 'v1.4.0');
    assert.equal(textIsValid(s), true);
  });

  it('backspace removes the last character', () => {
    let s = reduceTextInput(EMPTY_TEXT, { kind: 'char', ch: 'a' });
    s = reduceTextInput(s, { kind: 'char', ch: 'b' });
    s = reduceTextInput(s, { kind: 'backspace' });
    assert.equal(s.value, 'a');
  });

  it('backspace on empty is a no-op', () => {
    assert.equal(reduceTextInput(EMPTY_TEXT, { kind: 'backspace' }).value, '');
  });

  it('whitespace-only is invalid', () => {
    const s = reduceTextInput(reduceTextInput(EMPTY_TEXT, { kind: 'char', ch: ' ' }), { kind: 'char', ch: ' ' });
    assert.equal(textIsValid(s), false);
  });
});

/**
 * File: src/ui/shell/text-input-state.ts
 * Purpose: Pure text-input model for the shell's free-text screen (custom
 *   source ref), replacing @clack's p.text. Kept pure so char/backspace/valid
 *   logic is node:test-covered without rendering Ink.
 * Consumers: none yet (the shell's free-text screen, added later).
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

export interface TextInputState {
  readonly value: string;
}

export const EMPTY_TEXT: TextInputState = { value: '' };

export type TextInputEvent =
  | { readonly kind: 'char'; readonly ch: string }
  | { readonly kind: 'backspace' }
  | { readonly kind: 'clear' };

export function reduceTextInput(s: TextInputState, e: TextInputEvent): TextInputState {
  switch (e.kind) {
    case 'char':
      return { value: s.value + e.ch };
    case 'backspace':
      return { value: s.value.slice(0, -1) };
    case 'clear':
      return EMPTY_TEXT;
  }
}

export function textIsValid(s: TextInputState): boolean {
  return s.value.trim().length > 0;
}

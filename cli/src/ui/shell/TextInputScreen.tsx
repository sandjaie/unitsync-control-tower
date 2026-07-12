/**
 * File: cli/src/ui/shell/TextInputScreen.tsx
 * Purpose: Free-text entry screen (custom source ref), replacing @clack's p.text.
 *   Built from Ink's useInput char accumulation — no ink-text-input dependency.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import { EMPTY_TEXT, reduceTextInput, textIsValid } from './text-input-state.js';

export function TextInputScreen({
  prompt,
  onSubmit,
  onBack,
}: {
  readonly prompt: string;
  readonly onSubmit: (value: string) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const [state, dispatch] = useReducer(reduceTextInput, EMPTY_TEXT);
  useInput((input, key) => {
    if (key.escape) onBack();
    else if (key.return) {
      if (textIsValid(state)) onSubmit(state.value.trim());
    } else if (key.backspace || key.delete) dispatch({ kind: 'backspace' });
    else if (input && !key.ctrl && !key.meta) dispatch({ kind: 'char', ch: input });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">{prompt}</Text>
      <Text>
        › {state.value}
        <Text inverse> </Text>
      </Text>
      {!textIsValid(state) ? <Text dimColor>required</Text> : null}
    </Box>
  );
}

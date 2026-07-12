/**
 * File: cli/src/ui/shell/ConfirmQuitScreen.tsx
 * Purpose: Root-quit confirmation. Quitting from the Menu is not immediate —
 *   Esc/Quit-row pushes this; only an affirmative here ends the session.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text, useInput } from 'ink';

export function ConfirmQuitScreen({
  onQuit,
  onBack,
}: {
  readonly onQuit: () => void;
  readonly onBack: () => void;
}): React.ReactElement {
  useInput((input, key) => {
    if (key.return || input === 'y' || input === 'Y') onQuit();
    else if (key.escape || input === 'n' || input === 'N') onBack();
  });
  return (
    <Box flexDirection="column">
      <Text color="yellow">Quit UnitSync Control Tower?</Text>
      <Text dimColor>Enter / y — quit · Esc / n — back to menu</Text>
    </Box>
  );
}

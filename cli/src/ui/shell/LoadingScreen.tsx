/**
 * File: cli/src/ui/shell/LoadingScreen.tsx
 * Purpose: An inert "loading…" screen shown while an async fetch (e.g. the ref
 *   catalog) is in flight and the real screen can't render yet. Only Esc (back)
 *   is wired — no Enter/action keys — so a keypress during the fetch can't start
 *   a second action or push the wrong screen onto the stack.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text, useInput } from 'ink';

export function LoadingScreen({
  message,
  onBack,
}: {
  readonly message: string;
  readonly onBack: () => void;
}): React.ReactElement {
  useInput((_input, key) => {
    if (key.escape || key.leftArrow) onBack();
  });
  return (
    <Box>
      <Text dimColor>{message} · Esc to go back</Text>
    </Box>
  );
}

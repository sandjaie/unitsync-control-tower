/**
 * File: src/ui/shell/ConfirmScreen.tsx
 * Purpose: Deploy confirm gate (replaces wizard.confirmDeploy). Esc pops back to
 *   change env/apps without restarting — the in-flow edit the linear prompts
 *   couldn't do.
 * Consumers: none yet — the shell root (added later).
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text, useInput } from 'ink';

export function ConfirmScreen({
  summary,
  onConfirm,
  onBack,
}: {
  readonly summary: readonly string[];
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}): React.ReactElement {
  useInput((_input, key) => {
    if (key.escape) onBack();
    else if (key.return) onConfirm();
  });
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="green" paddingX={1}>
      {summary.map((line, i) => (
        <Text key={i}>{line}</Text>
      ))}
      <Text dimColor>Enter deploy · Esc back</Text>
    </Box>
  );
}

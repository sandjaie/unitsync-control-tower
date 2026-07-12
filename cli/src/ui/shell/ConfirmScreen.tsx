/**
 * File: cli/src/ui/shell/ConfirmScreen.tsx
 * Purpose: Deploy confirm gate (replaces wizard.confirmDeploy). Esc pops back to
 *   change env/apps without restarting — the in-flow edit the linear prompts
 *   couldn't do.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text, useInput } from 'ink';

export function ConfirmScreen({
  summary,
  onConfirm,
  onBack,
  ready = true,
}: {
  readonly summary: readonly string[];
  readonly onConfirm: () => void;
  readonly onBack: () => void;
  // False while the chosen source ref is still materializing — the summary path
  // isn't final yet, so Enter is blocked until it resolves (prevents confirming
  // a deploy against a stale/placeholder build path).
  readonly ready?: boolean;
}): React.ReactElement {
  useInput((_input, key) => {
    if (key.escape || key.leftArrow) onBack();
    else if (key.return && ready) onConfirm();
  });
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={ready ? 'green' : 'yellow'} paddingX={1}>
      {summary.map((line, i) => (
        <Text key={i}>{line}</Text>
      ))}
      <Text dimColor>{ready ? 'Enter deploy · Esc back' : 'resolving source ref… · Esc back'}</Text>
    </Box>
  );
}

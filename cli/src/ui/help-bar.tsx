/**
 * File: cli/src/ui/help-bar.tsx
 * Purpose: The shared context-aware navigation help bar for every Ink TUI
 *   screen — the SINGLE source of truth for control wording and format, so
 *   navigation stays consistent across the whole app and the bar can never
 *   disagree with a screen's real keybindings. Each screen passes only the
 *   keys active on that screen (formatHints is the pure, tested contract;
 *   the JSX is a thin dim one-liner). Ctrl+C is deliberately never shown —
 *   it is an OS interrupt, not a uct navigation control.
 * Consumers: cli/src/ui/dashboard/DashboardBody.tsx, cli/src/ui/deploy-view/DeployView.tsx, cli/src/ui/list-picker/ListPicker.tsx, cli/src/ui/shell/Frame.tsx, cli/src/ui/shell/selection-constants.ts
 * Feature: UnitSync deploy control tower — shared TUI help bar.
 */

import React from 'react';
import { Box, Text } from 'ink';

export interface KeyHint {
  readonly keys: string;
  readonly label: string;
}

/** The app's canonical control vocabulary — reference these, never inline
 * new wording, so every screen reads the same. */
export const HINT = {
  move: { keys: '↑↓', label: 'Move' },
  select: { keys: 'Space', label: 'Select' },
  open: { keys: 'Enter', label: 'Open' },
  confirm: { keys: 'Enter', label: 'Confirm' },
  back: { keys: 'Esc', label: 'Back' },
} as const satisfies Record<string, KeyHint>;

/** Pure format: `[Esc] Back · [↑↓] Move …`. The contract the whole TUI relies on. */
export function formatHints(hints: readonly KeyHint[]): string {
  return hints.map((h) => `[${h.keys}] ${h.label}`).join(' · ');
}

export function HelpBar({ hints }: { hints: readonly KeyHint[] }): React.ReactElement {
  return (
    <Box marginTop={1}>
      <Text dimColor>{formatHints(hints)}</Text>
    </Box>
  );
}

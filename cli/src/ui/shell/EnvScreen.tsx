/**
 * File: cli/src/ui/shell/EnvScreen.tsx
 * Purpose: Environment picker as an Ink screen. Single-select list over the
 *   passed envs array; disabled envs (e.g. production, not yet provisioned)
 *   render locked and are skipped by the cursor's default selection.
 * Consumers: cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  reducePicker, initialPickerState, cursorRow, type PickerRow,
} from '../list-picker/list-picker-state.js';

export function EnvScreen({
  envs,
  onPick,
  onBack,
}: {
  readonly envs: readonly { key: string; label: string; hint: string; enabled: boolean }[];
  readonly onPick: (key: string) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const firstEnabled = envs.findIndex((e) => e.enabled);
  const rows: PickerRow[] = envs.map((e, i) => ({
    id: e.key,
    label: e.label,
    badges: [e.hint],
    selectable: e.enabled,
    selected: i === firstEnabled,
  }));
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(rows, 'single'));
  useInput((_input, key) => {
    if (key.escape || key.leftArrow) onBack();
    else if (key.return) {
      const row = cursorRow(state);
      if (row && row.selectable) onPick(row.id);
    } else if (key.upArrow) dispatch({ kind: 'moveUp' });
    else if (key.downArrow) dispatch({ kind: 'moveDown' });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">Which environment?</Text>
      {state.rows.map((r, i) => {
        const active = i === state.cursor;
        const colorProp = active ? ({ color: 'green' } as const) : {};
        return (
          <Box key={r.id}>
            <Text dimColor={!r.selectable} {...colorProp}>
              {active ? '› ' : '  '}{r.label}
            </Text>
            {r.badges[0] ? <Text dimColor>  {r.badges[0]}</Text> : null}
          </Box>
        );
      })}
    </Box>
  );
}

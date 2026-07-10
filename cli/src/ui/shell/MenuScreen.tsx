/**
 * File: cli/src/ui/shell/MenuScreen.tsx
 * Purpose: Root action menu as an Ink screen (replaces wizard.pickAction).
 *   Single-select list over ACTION_ROWS; the only screen where Esc = quit
 *   is enforced by the Shell, not here.
 * Consumers: cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  reducePicker, initialPickerState, cursorRow, type PickerRow,
} from '../list-picker/list-picker-state.js';
import type { Action } from '../wizard.js';

const ACTION_ROWS: PickerRow[] = [
  { id: 'deploy', label: 'Deploy', badges: ['build-gated rollout'], selectable: true, selected: true },
  { id: 'deployArtifact', label: 'Deploy frontend from artifact', badges: ['no rebuild'], selectable: true, selected: false },
  { id: 'build', label: 'Build', badges: ['build + push images'], selectable: true, selected: false },
  { id: 'migrate', label: 'Migrate', badges: ['run Flyway gate only'], selectable: true, selected: false },
  { id: 'status', label: 'Status', badges: ['service · tasks · health'], selectable: true, selected: false },
  { id: 'logs', label: 'Logs', badges: ['recent backend logs'], selectable: true, selected: false },
  { id: 'doctor', label: 'Doctor', badges: ['preflight checks'], selectable: true, selected: false },
  { id: 'rollback', label: 'Rollback', badges: ['revert to previous revision'], selectable: true, selected: false },
  { id: 'prune', label: 'Prune', badges: ['deregister old revisions'], selectable: true, selected: false },
  { id: 'quit', label: 'Quit', badges: [], selectable: true, selected: false },
];

export function MenuScreen({
  onPick,
  onQuit,
}: {
  readonly onPick: (a: Action) => void;
  readonly onQuit: () => void;
}): React.ReactElement {
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(ACTION_ROWS, 'single'));
  useInput((_input, key) => {
    if (key.escape) onQuit();
    else if (key.return) {
      const row = cursorRow(state);
      if (row) {
        if (row.id === 'quit') onQuit();
        else onPick(row.id as Action);
      }
    } else if (key.upArrow) dispatch({ kind: 'moveUp' });
    else if (key.downArrow) dispatch({ kind: 'moveDown' });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">What do you want to do?</Text>
      {state.rows.map((r, i) => {
        const active = i === state.cursor;
        const colorProp = active ? ({ color: 'green' } as const) : {};
        return (
          <Box key={r.id}>
            <Text {...colorProp}>{active ? '› ' : '  '}{r.label}</Text>
            {r.badges[0] ? <Text dimColor>  {r.badges[0]}</Text> : null}
          </Box>
        );
      })}
    </Box>
  );
}

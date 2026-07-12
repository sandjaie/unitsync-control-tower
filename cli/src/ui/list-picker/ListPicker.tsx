/**
 * File: cli/src/ui/list-picker/ListPicker.tsx
 * Purpose: Ink render for the reusable list-picker. Bordered emerald panel,
 *   one line per row (cursor caret, multi-select checkbox, badges, locked rows
 *   dimmed), an optional passive footer note, and the shared HelpBar.
 *   no test imports this file (UCT-12) — rendering is manually TTY-verified.
 * Consumers: cli/src/ui/list-picker/run.ts, cli/src/ui/shell/SelectionScreenRouter.tsx
 * Feature: UnitSync deploy control tower — Phase 3 list navigation.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import { HelpBar, HINT } from '../help-bar.js';
import {
  reducePicker,
  initialPickerState,
  selectedIds,
  type PickerRow,
  type PickerMode,
} from './list-picker-state.js';

export function ListPicker(props: {
  readonly title: string;
  readonly rows: PickerRow[];
  readonly mode: PickerMode;
  readonly note?: string;
  readonly onConfirm: (ids: string[]) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(props.rows, props.mode));

  useInput((input, key) => {
    if (key.escape) props.onBack();
    else if (key.return) props.onConfirm(selectedIds(state));
    else if (key.upArrow) dispatch({ kind: 'moveUp' });
    else if (key.downArrow) dispatch({ kind: 'moveDown' });
    else if (input === ' ') dispatch({ kind: 'toggle' });
  });

  const hints =
    props.mode === 'multi'
      ? [HINT.move, HINT.select, HINT.confirm, HINT.back]
      : [HINT.move, HINT.confirm, HINT.back];

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="green" paddingX={1}>
      <Text color="green" bold>{props.title}</Text>
      <Box flexDirection="column" marginTop={1}>
        {state.rows.map((row, i) => {
          const cursor = i === state.cursor ? '❯' : ' ';
          const box = props.mode === 'multi'
            ? row.selectable ? (row.selected ? '[x]' : '[ ]') : '[·]'
            : row.selectable ? (row.selected ? '(o)' : '( )') : '   ';
          const badges = row.badges.length ? `  ${row.badges.join(' · ')}` : '';
          const colorProp = i === state.cursor ? ({ color: 'cyan' } as const) : {};
          return (
            <Text key={row.id} dimColor={!row.selectable} {...colorProp}>
              {`${cursor} ${box} ${row.label}${badges}`}
            </Text>
          );
        })}
      </Box>
      {props.note ? (
        <Box marginTop={1}><Text dimColor>{props.note}</Text></Box>
      ) : null}
      <Box marginTop={1}><HelpBar hints={hints} /></Box>
    </Box>
  );
}

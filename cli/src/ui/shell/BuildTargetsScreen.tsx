/**
 * File: cli/src/ui/shell/BuildTargetsScreen.tsx
 * Purpose: Build-target picker as an Ink screen (replaces wizard.pickBuildTargets's
 *   multiselect step). Multi-select list over BUILD_TARGET_OPTIONS; Space
 *   toggles, Enter confirms with the selected ids as BuildTargetKey[].
 * Consumers: cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  reducePicker, initialPickerState, selectedIds, type PickerRow,
} from '../list-picker/list-picker-state.js';
import { BUILD_TARGET_OPTIONS } from '../wizard.js';
import type { BuildTargetKey } from '../../../../backend/src/commands/build.js';

const BUILD_ROWS: PickerRow[] = BUILD_TARGET_OPTIONS.map((o) => ({
  id: o.value,
  label: o.label,
  badges: o.hint ? [o.hint] : [],
  selectable: true,
  selected: false,
}));

export function BuildTargetsScreen({
  onPick,
  onBack,
}: {
  readonly onPick: (targets: BuildTargetKey[]) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(BUILD_ROWS, 'multi'));
  useInput((input, key) => {
    if (key.escape || key.leftArrow) onBack();
    else if (key.return) {
      const ids = selectedIds(state);
      if (ids.length > 0) onPick(ids as BuildTargetKey[]);
    } else if (key.upArrow) dispatch({ kind: 'moveUp' });
    else if (key.downArrow) dispatch({ kind: 'moveDown' });
    else if (input === ' ') dispatch({ kind: 'toggle' });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">What do you want to build?</Text>
      {state.rows.map((r, i) => {
        const active = i === state.cursor;
        const colorProp = active ? ({ color: 'green' } as const) : {};
        const box = r.selected ? '[x]' : '[ ]';
        return (
          <Box key={r.id}>
            <Text {...colorProp}>{active ? '› ' : '  '}{box} {r.label}</Text>
            {r.badges[0] ? <Text dimColor>  {r.badges[0]}</Text> : null}
          </Box>
        );
      })}
    </Box>
  );
}

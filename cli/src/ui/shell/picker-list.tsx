/**
 * File: cli/src/ui/shell/picker-list.tsx
 * Purpose: Shared Ink list-row rendering for shell picker screens.
 * Consumers: cli/src/ui/shell/BuildTargetsScreen.tsx, cli/src/ui/shell/DeployPlanScreen.tsx, cli/src/ui/shell/EnvScreen.tsx, cli/src/ui/shell/MenuScreen.tsx, cli/src/ui/shell/SourceRefScreen.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text } from 'ink';
import type { PickerState } from '../list-picker/list-picker-state.js';

export function PickerListRows({
  state,
  showCheckbox = false,
  dimUnselectable = false,
}: {
  readonly state: PickerState;
  readonly showCheckbox?: boolean;
  readonly dimUnselectable?: boolean;
}): React.ReactElement {
  return (
    <>
      {state.rows.map((r, i) => {
        const active = i === state.cursor;
        const colorProp = active ? ({ color: 'green' } as const) : {};
        const prefix = active ? '› ' : '  ';
        const box = showCheckbox ? `${r.selected ? '[x]' : '[ ]'} ` : '';
        return (
          <Box key={r.id}>
            <Text dimColor={dimUnselectable && !r.selectable} {...colorProp}>
              {prefix}{box}{r.label}
            </Text>
            {r.badges[0] ? <Text dimColor>  {r.badges[0]}</Text> : null}
          </Box>
        );
      })}
    </>
  );
}

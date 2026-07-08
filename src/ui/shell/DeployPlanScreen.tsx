/**
 * File: src/ui/shell/DeployPlanScreen.tsx
 * Purpose: Deploy-target picker as an Ink screen (replaces wizard.pickDeployPlan's
 *   multiselect step). Multi-select list over DEPLOY_TARGET_OPTIONS; Space
 *   toggles, Enter confirms via toDeployPlan.
 * Consumers: none yet — the shell root (added later).
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  reducePicker, initialPickerState, selectedIds, type PickerRow,
} from '../list-picker/list-picker-state.js';
import { DEPLOY_TARGET_OPTIONS, toDeployPlan, type DeployTarget } from '../wizard.js';
import type { FrontendAppKey } from '../../config/environments.js';

const DEPLOY_ROWS: PickerRow[] = DEPLOY_TARGET_OPTIONS.map((o) => ({
  id: o.value,
  label: o.label,
  badges: o.hint ? [o.hint] : [],
  selectable: true,
  selected: false,
}));

export function DeployPlanScreen({
  onPick,
  onBack,
}: {
  readonly onPick: (plan: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] }) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(DEPLOY_ROWS, 'multi'));
  useInput((input, key) => {
    if (key.escape) onBack();
    else if (key.return) {
      const ids = selectedIds(state);
      if (ids.length > 0) onPick(toDeployPlan(ids as DeployTarget[]));
    } else if (key.upArrow) dispatch({ kind: 'moveUp' });
    else if (key.downArrow) dispatch({ kind: 'moveDown' });
    else if (input === ' ') dispatch({ kind: 'toggle' });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">What do you want to deploy?</Text>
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

/**
 * File: cli/src/ui/shell/SourceRefScreen.tsx
 * Purpose: Source-ref picker as an Ink screen (replaces wizard.pickSourceRef's
 *   select step). Single-select list built from buildSourceRefOptions; the
 *   chosen row maps back through its byValue map to a typed SourceRefPickValue.
 * Consumers: cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useMemo, useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  reducePicker, initialPickerState, cursorRow, type PickerRow,
} from '../list-picker/list-picker-state.js';
import { buildSourceRefOptions, type SourceRefPickValue } from '../wizard.js';
import type { RefCatalog } from '../../../../backend/src/build/source-ref.js';

export function SourceRefScreen({
  catalog,
  latestRelease,
  localPath,
  onPick,
  onBack,
}: {
  readonly catalog: RefCatalog;
  readonly latestRelease: string | null;
  readonly localPath: string;
  readonly onPick: (v: SourceRefPickValue) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const { options, byValue } = useMemo(
    () => buildSourceRefOptions(catalog, latestRelease, localPath),
    [catalog, latestRelease, localPath],
  );
  const rows: PickerRow[] = useMemo(
    () => options.map((o, i) => ({
      id: o.value,
      label: o.label,
      badges: o.hint ? [o.hint] : [],
      selectable: true,
      selected: i === 0,
    })),
    [options],
  );
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(rows, 'single'));
  useInput((_input, key) => {
    if (key.escape || key.leftArrow) onBack();
    else if (key.return) {
      const row = cursorRow(state);
      const value = row && byValue.get(row.id);
      if (value) onPick(value);
    } else if (key.upArrow) dispatch({ kind: 'moveUp' });
    else if (key.downArrow) dispatch({ kind: 'moveDown' });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">Build unitsync-core from:</Text>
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

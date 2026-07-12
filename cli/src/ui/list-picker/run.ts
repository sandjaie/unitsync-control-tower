/**
 * File: cli/src/ui/list-picker/run.ts
 * Purpose: Mount the Ink list-picker and resolve the operator's choice — a set
 *   of selected ids on Enter, or cancelled on Esc. Unmounts BEFORE resolving in
 *   both paths so the terminal is clean before the caller continues (the Phase 2
 *   lesson: never leave the Ink view mounted).
 * Consumers: cli/src/commands/prune.ts, cli/src/commands/rollback.ts, cli/src/ui/shell/run-deploy-from-artifact.ts
 * Feature: UnitSync deploy control tower — Phase 3 list navigation.
 */
import React from 'react';
import { render } from 'ink';
import { ListPicker } from './ListPicker.js';
import type { PickerRow, PickerMode } from './list-picker-state.js';

export interface ListPickerConfig {
  readonly title: string;
  readonly rows: PickerRow[];
  readonly mode: PickerMode;
  readonly note?: string;
}

export type PickerResult =
  | { readonly confirmed: true; readonly ids: string[] }
  | { readonly confirmed: false };

export async function runListPicker(config: ListPickerConfig): Promise<PickerResult> {
  let outcome: PickerResult = { confirmed: false };
  const app = render(
    React.createElement(ListPicker, {
      title: config.title,
      rows: config.rows,
      mode: config.mode,
      ...(config.note !== undefined ? { note: config.note } : {}),
      onConfirm: (ids: string[]) => {
        outcome = { confirmed: true, ids };
        app.unmount();
      },
      onBack: () => {
        outcome = { confirmed: false };
        app.unmount();
      },
    }),
  );
  await app.waitUntilExit();
  return outcome;
}

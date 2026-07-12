/**
 * File: cli/src/ui/shell/selection-constants.ts
 * Purpose: Static rows and key-hint maps for the unified shell selection flow.
 *   Keeping these values outside Shell.tsx leaves the shell entrypoint focused
 *   on Ink mount/unmount lifecycle.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx, cli/src/ui/shell/Shell.tsx, cli/src/ui/shell/selection-helpers.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import { HINT, type KeyHint } from '../help-bar.js';
import type { PickerRow } from '../list-picker/list-picker-state.js';
import type { EnvKey } from '../../../../backend/src/config/environments.js';
import type { Screen } from './screen-stack.js';

/** The app choices offered by the deploy-from-artifact flow (cac/platform —
 * the only apps in FrontendAppKey, per the artifact-split plan). */
export const ARTIFACT_APP_ROWS: PickerRow[] = [
  { id: 'cac', label: 'CAC', badges: [], selectable: true, selected: true },
  { id: 'platform', label: 'Platform Admin', badges: [], selectable: true, selected: false },
];

/** Rollback's first choice: backend task-def revision vs a frontend artifact. */
export const ROLLBACK_KIND_ROWS: PickerRow[] = [
  { id: 'backend', label: 'Backend', badges: ['ECS task-def revision'], selectable: true, selected: true },
  { id: 'frontend', label: 'Frontend', badges: ['older deployed artifact'], selectable: true, selected: false },
];

/** The empty-artifact hand-off's two choices — deploy never builds inline,
 * so the only ways forward are into the Build flow or back to the menu. */
export const EMPTY_ARTIFACT_ROWS: PickerRow[] = [
  { id: 'build', label: 'Go to Build', badges: [], selectable: true, selected: true },
  { id: 'cancel', label: 'Cancel', badges: [], selectable: true, selected: false },
];

export const ENV_KEYS: readonly EnvKey[] = ['staging', 'production'];

export const HINTS: Record<Screen['kind'], readonly KeyHint[]> = {
  menu: [HINT.move, HINT.open, HINT.back],
  sourceRef: [HINT.move, HINT.open, HINT.back],
  buildTargets: [HINT.move, HINT.select, HINT.confirm, HINT.back],
  env: [HINT.move, HINT.open, HINT.back],
  deployPlan: [HINT.move, HINT.select, HINT.confirm, HINT.back],
  confirm: [HINT.confirm, HINT.back],
  textInput: [HINT.confirm, HINT.back],
  confirmQuit: [HINT.confirm, HINT.back],
  artifactApp: [HINT.move, HINT.open, HINT.back],
  rollbackKind: [HINT.move, HINT.open, HINT.back],
  emptyArtifact: [HINT.confirm, HINT.back],
};

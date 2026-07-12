/**
 * File: cli/src/ui/shell/SelectionScreenRouter.tsx
 * Purpose: Render router for the unified shell selection screens. It owns no
 *   state; it maps the hook-owned top screen and callbacks onto the existing
 *   Ink screen components.
 * Consumers: cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import React from 'react';
import type { EnvConfig } from '../../../../backend/src/config/environments.js';
import { ListPicker } from '../list-picker/ListPicker.js';
import { MenuScreen } from './MenuScreen.js';
import { SourceRefScreen } from './SourceRefScreen.js';
import { LoadingScreen } from './LoadingScreen.js';
import { EnvScreen } from './EnvScreen.js';
import { DeployPlanScreen } from './DeployPlanScreen.js';
import { BuildTargetsScreen } from './BuildTargetsScreen.js';
import { ConfirmScreen } from './ConfirmScreen.js';
import { TextInputScreen } from './TextInputScreen.js';
import { ConfirmQuitScreen } from './ConfirmQuitScreen.js';
import { ARTIFACT_APP_ROWS, EMPTY_ARTIFACT_ROWS, ROLLBACK_KIND_ROWS } from './selection-constants.js';
import { deployPlanSummary, envRows } from './selection-helpers.js';
import type { ResolvedAction } from './selection-types.js';
import type { SelectionFlow } from './use-selection-flow.js';

type SelectionScreenRouterProps = {
  readonly env: EnvConfig;
  readonly selection: SelectionFlow;
  readonly onResolve: (action: ResolvedAction) => void;
};

type ScreenKind = SelectionFlow['top']['kind'];
type ScreenRenderer = (props: SelectionScreenRouterProps) => React.ReactElement;

const SCREEN_RENDERERS: Record<ScreenKind, ScreenRenderer> = {
  menu: renderMenu,
  confirmQuit: renderConfirmQuit,
  sourceRef: renderSourceRef,
  textInput: renderTextInput,
  env: renderEnv,
  rollbackKind: renderRollbackKind,
  artifactApp: renderArtifactApp,
  emptyArtifact: renderEmptyArtifact,
  deployPlan: renderDeployPlan,
  buildTargets: renderBuildTargets,
  confirm: renderConfirm,
};

export function SelectionScreenRouter(props: SelectionScreenRouterProps): React.ReactElement {
  return SCREEN_RENDERERS[props.selection.top.kind](props);
}

function renderMenu({ selection }: SelectionScreenRouterProps): React.ReactElement {
  return <MenuScreen onPick={selection.onMenuPick} onQuit={selection.onQuitRequest} />;
}

function renderConfirmQuit({ selection, onResolve }: SelectionScreenRouterProps): React.ReactElement {
  return <ConfirmQuitScreen onQuit={() => onResolve({ kind: 'quit' })} onBack={selection.goMenu} />;
}

function renderSourceRef({ selection }: SelectionScreenRouterProps): React.ReactElement {
  if (selection.catalog) {
    return (
      <SourceRefScreen
        catalog={selection.catalog}
        latestRelease={selection.latestRelease}
        localPath={selection.localPath}
        onPick={selection.onSourceRefPick}
        onBack={selection.goMenu}
      />
    );
  }
  // Catalog still fetching: render an INERT loading screen (Esc = back to menu),
  // never a live MenuScreen — a keypress during the fetch must not start a
  // second action or push quit-confirm onto the source-ref stack.
  return <LoadingScreen message="Loading source refs…" onBack={selection.goMenu} />;
}

function renderTextInput({ selection }: SelectionScreenRouterProps): React.ReactElement {
  const top = selection.top as Extract<SelectionFlow['top'], { kind: 'textInput' }>;
  return (
    <TextInputScreen
      prompt={top.prompt}
      onSubmit={selection.onTextInputSubmit}
      onBack={selection.onBack}
    />
  );
}

function renderEnv({ env, selection }: SelectionScreenRouterProps): React.ReactElement {
  return <EnvScreen envs={envRows(env)} onPick={selection.onEnvPick} onBack={selection.onBack} />;
}

function renderRollbackKind({ selection }: SelectionScreenRouterProps): React.ReactElement {
  return (
    <ListPicker
      title="Rollback what?"
      rows={ROLLBACK_KIND_ROWS}
      mode="single"
      onConfirm={(ids) => {
        const id = ids[0];
        if (id) selection.onRollbackKindPick(id);
      }}
      onBack={selection.goMenu}
    />
  );
}

function renderArtifactApp({ selection }: SelectionScreenRouterProps): React.ReactElement {
  return (
    <ListPicker
      title={selection.flow.next === 'rollbackFrontend' ? 'Which app? (rollback)' : 'Which app? (deploy from artifact — no rebuild)'}
      rows={ARTIFACT_APP_ROWS}
      mode="single"
      onConfirm={(ids) => {
        const id = ids[0];
        if (id) selection.onArtifactAppPick(id);
      }}
      onBack={selection.goMenu}
    />
  );
}

function renderEmptyArtifact({ env, selection }: SelectionScreenRouterProps): React.ReactElement {
  const { flow } = selection;
  return (
    <ListPicker
      title={`No artifacts found for ${flow.artifactApp ?? 'this app'}/${flow.envKey ?? env.key} — build one first?`}
      rows={EMPTY_ARTIFACT_ROWS}
      mode="single"
      onConfirm={(ids) => {
        if (ids[0] === 'build') selection.goBuild();
        else selection.goMenu();
      }}
      onBack={selection.goMenu}
    />
  );
}

function renderDeployPlan({ selection }: SelectionScreenRouterProps): React.ReactElement {
  return <DeployPlanScreen onPick={selection.onDeployPlanPick} onBack={selection.onBack} />;
}

function renderBuildTargets({ selection }: SelectionScreenRouterProps): React.ReactElement {
  return <BuildTargetsScreen onPick={selection.onBuildTargetsPick} onBack={selection.onBack} />;
}

function renderConfirm({ env, selection }: SelectionScreenRouterProps): React.ReactElement {
  const { flow } = selection;
  // For a local-override ref the displayed localPath is already correct; for a
  // managed ref, the path is final only once materializeSourceRef resolves FOR
  // THE CURRENT ref. Comparing the stored pairing's ref to flow.sourceRef means
  // a path materialized for a previously-chosen ref is never treated as ready.
  const pathForCurrentRef =
    selection.materialized && selection.materialized.ref === flow.sourceRef ? selection.materialized.path : null;
  const pathReady = selection.usingLocalOverride || pathForCurrentRef !== null;
  return (
    <ConfirmScreen
      summary={deployPlanSummary(
        env,
        flow.next === 'migrate' ? { deployBackend: false, runMigrate: true, frontends: [] } : flow.plan,
        pathForCurrentRef ?? selection.localPath,
      )}
      ready={pathReady}
      onConfirm={selection.onConfirm}
      onBack={selection.onBack}
    />
  );
}

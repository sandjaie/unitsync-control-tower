/**
 * File: cli/src/ui/shell/use-selection-flow.ts
 * Purpose: Custom React hook that owns the unified shell selection state
 *   machine: stack navigation, in-flight flow state, lazy source catalog load,
 *   source materialization, and all callbacks that resolve a selection action.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx, cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import React, { useReducer } from 'react';
import type { BuildTargetKey } from '../../../../backend/src/commands/build.js';
import type { FrontendAppKey } from '../../../../backend/src/config/environments.js';
import { repoRoot } from '../../../../backend/src/build/docker.js';
import {
  type SourceRef,
  type SourceRefRequest,
  type RefCatalog,
} from '../../../../backend/src/build/source-ref.js';
import type { Action, SourceRefPickValue } from '../wizard.js';
import { ROOT, pushScreen, topScreen, type Screen, type ScreenStack } from './screen-stack.js';
import { reduceStack } from './selection-helpers.js';
import type { FlowState, ResolvedAction, SelectionSeed } from './selection-types.js';
import { createSelectionFlowHandlers } from './selection-flow-handlers.js';
import { useRefCatalogLoader, useSourceMaterialization } from './use-selection-effects.js';

export interface SelectionFlow {
  readonly stack: ScreenStack;
  readonly top: Screen;
  readonly flow: FlowState;
  readonly catalog: RefCatalog | null;
  readonly latestRelease: string | null;
  readonly materialized: { readonly ref: SourceRef; readonly path: string } | null;
  readonly localPath: string;
  readonly usingLocalOverride: boolean;
  readonly goMenu: () => void;
  readonly goBuild: () => void;
  readonly onBack: () => void;
  readonly onMenuPick: (action: Action) => void;
  readonly onQuitRequest: () => void;
  readonly resolveSourceRefValue: (request: SourceRefRequest) => Promise<void>;
  readonly pickToRequest: (value: Exclude<SourceRefPickValue, { kind: 'custom' }>) => SourceRefRequest;
  readonly onSourceRefPick: (value: SourceRefPickValue) => void;
  readonly onTextInputSubmit: (value: string) => void;
  readonly onRollbackKindPick: (id: string) => void;
  readonly onArtifactAppPick: (id: string) => void;
  readonly onEnvPick: (key: string) => void;
  readonly onDeployPlanPick: (plan: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] }) => void;
  readonly onBuildTargetsPick: (targets: BuildTargetKey[]) => void;
  readonly onConfirm: () => void;
}

export function useSelectionFlow({
  repo,
  seed,
  onResolve,
}: {
  readonly repo: string | undefined;
  readonly seed?: SelectionSeed;
  readonly onResolve: (action: ResolvedAction) => void;
}): SelectionFlow {
  const [stack, dispatch] = useReducer(reduceStack, seed ? pushScreen(ROOT, seed.screen) : ROOT);
  const [flow, setFlow] = React.useState<FlowState>(seed?.flow ?? {});
  const [catalog, setCatalog] = React.useState<RefCatalog | null>(null);
  const [latestRelease, setLatestRelease] = React.useState<string | null>(null);
  // The materialized path is stored TOGETHER WITH the ref it belongs to, so a
  // path materialized for ref A can never be mistaken as ready for ref B (the
  // operator backs up and picks a different ref). `ready` compares the stored
  // ref against the current one — a stale pairing simply doesn't match, which
  // closes the first-render race that a plain `path | null` had.
  const [materialized, setMaterialized] = React.useState<{ ref: SourceRef; path: string } | null>(null);
  const localPath = repoRoot(repo);
  const usingLocalOverride = repo !== undefined || process.env.UNITSYNC_REPO !== undefined;

  const top = topScreen(stack);
  useSourceMaterialization({ topKind: top.kind, sourceRef: flow.sourceRef, dispatch, setMaterialized });
  useRefCatalogLoader({ topKind: top.kind, catalog, usingLocalOverride, dispatch, setCatalog, setLatestRelease });

  const handlers = createSelectionFlowHandlers({
    dispatch,
    flow,
    localPath,
    onResolve,
    setFlow,
    usingLocalOverride,
  });

  return {
    stack,
    top,
    flow,
    catalog,
    latestRelease,
    materialized,
    localPath,
    usingLocalOverride,
    ...handlers,
  };
}

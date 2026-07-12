/**
 * File: cli/src/ui/shell/selection-flow-handlers.ts
 * Purpose: Callback factory for the unified shell selection flow. It translates
 *   menu picks, source-ref choices, environment picks, and confirmations into
 *   stack transitions or resolved shell actions.
 * Consumers: cli/src/ui/shell/use-selection-flow.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import * as p from '@clack/prompts';
import type React from 'react';
import type { BuildTargetKey } from '../../../../backend/src/commands/build.js';
import type { EnvKey, FrontendAppKey } from '../../../../backend/src/config/environments.js';
import {
  resolveSourceRef,
  type SourceRefRequest,
} from '../../../../backend/src/build/source-ref.js';
import type { Action, SourceRefPickValue } from '../wizard.js';
import type { StackAction } from './selection-helpers.js';
import type { FlowState, ResolvedAction } from './selection-types.js';

type DeployPlan = { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] };

export interface SelectionFlowHandlers {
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
  readonly onDeployPlanPick: (plan: DeployPlan) => void;
  readonly onBuildTargetsPick: (targets: BuildTargetKey[]) => void;
  readonly onConfirm: () => void;
}

interface SelectionFlowHandlerContext {
  readonly dispatch: React.Dispatch<StackAction>;
  readonly flow: FlowState;
  readonly localPath: string;
  readonly onResolve: (action: ResolvedAction) => void;
  readonly setFlow: React.Dispatch<React.SetStateAction<FlowState>>;
  readonly usingLocalOverride: boolean;
}

export function createSelectionFlowHandlers(ctx: SelectionFlowHandlerContext): SelectionFlowHandlers {
  const resolve = (request: SourceRefRequest): Promise<void> => resolveSourceRefValue(ctx, request);

  return {
    goMenu: () => goMenu(ctx),
    goBuild: () => goBuild(ctx),
    onBack: () => ctx.dispatch({ kind: 'pop' }),
    onMenuPick: (action) => onMenuPick(ctx, action),
    onQuitRequest: () => ctx.dispatch({ kind: 'push', screen: { kind: 'confirmQuit' } }),
    resolveSourceRefValue: resolve,
    pickToRequest: (value) => pickToRequest(ctx, value),
    onSourceRefPick: (value) => onSourceRefPick(ctx, resolve, value),
    onTextInputSubmit: (value) => void resolve({ kind: 'custom', value }),
    onRollbackKindPick: (id) => onRollbackKindPick(ctx, id),
    onArtifactAppPick: (id) => onArtifactAppPick(ctx, id),
    onEnvPick: (key) => onEnvPick(ctx, key),
    onDeployPlanPick: (plan) => onDeployPlanPick(ctx, plan),
    onBuildTargetsPick: (targets) => onBuildTargetsPick(ctx, targets),
    onConfirm: () => onConfirm(ctx),
  };
}

function goMenu({ dispatch }: SelectionFlowHandlerContext): void {
  dispatch({ kind: 'replace', screen: { kind: 'menu' } });
}

/** Enter the build flow: sourceRef (or straight to env under a local override)
 * with `next: 'build'` — shared by the menu's Build row and the empty-artifact
 * screen's "Go to Build" hand-off. */
function goBuild({ dispatch, localPath, setFlow, usingLocalOverride }: SelectionFlowHandlerContext): void {
  setFlow({ next: 'build' });
  // --repo/UNITSYNC_REPO short-circuits to the local working copy with no
  // prompt at all (same local-override rule as resolveActionSourceRef) — skip
  // the sourceRef screen entirely and go straight to the next step.
  if (usingLocalOverride) {
    setFlow({ next: 'build', sourceRef: { kind: 'local', path: localPath } });
    dispatch({ kind: 'push', screen: { kind: 'env' } });
    return;
  }
  dispatch({ kind: 'push', screen: { kind: 'sourceRef', next: 'build' } });
}

function onMenuPick(ctx: SelectionFlowHandlerContext, action: Action): void {
  if (action === 'status' || action === 'logs' || action === 'doctor' || action === 'prune') {
    ctx.onResolve({ kind: action });
    return;
  }
  if (action === 'quit') return; // MenuScreen routes quit through onQuit
  if (action === 'rollback') {
    ctx.dispatch({ kind: 'push', screen: { kind: 'rollbackKind' } });
    return;
  }
  if (action === 'deployArtifact') {
    ctx.setFlow({ next: 'deployArtifact' });
    ctx.dispatch({ kind: 'push', screen: { kind: 'artifactApp' } });
    return;
  }
  if (action === 'build') {
    goBuild(ctx);
    return;
  }
  pushSourceRefStep(ctx, action === 'migrate' ? 'migrate' : 'deploy');
}

function pushSourceRefStep(
  { dispatch, localPath, setFlow, usingLocalOverride }: SelectionFlowHandlerContext,
  next: 'deploy' | 'migrate',
): void {
  setFlow({ next });
  // --repo/UNITSYNC_REPO short-circuits to the local working copy with no
  // prompt at all (same local-override rule as resolveActionSourceRef) — skip
  // the sourceRef screen entirely and go straight to the next step.
  if (usingLocalOverride) {
    setFlow({ next, sourceRef: { kind: 'local', path: localPath } });
    dispatch({ kind: 'push', screen: { kind: 'env' } }); // env for build AND deploy now
    return;
  }
  dispatch({ kind: 'push', screen: { kind: 'sourceRef', next: 'deploy' } });
}

/** Resolve a chosen source ref (from the picker or the custom-text screen) and
 * advance to env (build and deploy/migrate), applying the local-override
 * short-circuit when --repo/UNITSYNC_REPO is set. */
async function resolveSourceRefValue(
  { dispatch, localPath, setFlow, usingLocalOverride }: SelectionFlowHandlerContext,
  request: SourceRefRequest,
): Promise<void> {
  // resolveSourceRef throws for a mistyped custom tag/branch/sha (a common
  // operator slip). Catch it and return to the menu with the message instead
  // of letting the fire-and-forget rejection crash the process (Node >=22).
  try {
    const ref = usingLocalOverride ? { kind: 'local' as const, path: localPath } : await resolveSourceRef(request);
    setFlow((f) => ({ ...f, sourceRef: ref }));
    dispatch({ kind: 'push', screen: { kind: 'env' } }); // both build and deploy go to env now
  } catch (err) {
    p.log.error(err instanceof Error ? err.message : String(err));
    dispatch({ kind: 'replace', screen: { kind: 'menu' } });
  }
}

function pickToRequest(
  { localPath }: SelectionFlowHandlerContext,
  value: Exclude<SourceRefPickValue, { kind: 'custom' }>,
): SourceRefRequest {
  return value.kind === 'local' ? { kind: 'local', path: localPath } : value;
}

function onSourceRefPick(
  ctx: SelectionFlowHandlerContext,
  resolve: (request: SourceRefRequest) => Promise<void>,
  value: SourceRefPickValue,
): void {
  if (value.kind === 'custom') {
    ctx.dispatch({ kind: 'push', screen: { kind: 'textInput', prompt: 'Enter a tag, branch, or commit sha:' } });
    return;
  }
  void resolve(pickToRequest(ctx, value));
}

/** Rollback's first screen: backend resolves immediately (its own picker lives
 * inside rollbackBackendInteractive); frontend reuses the app/env pickers
 * already built for deploy-from-artifact. */
function onRollbackKindPick({ dispatch, onResolve, setFlow }: SelectionFlowHandlerContext, id: string): void {
  if (id === 'backend') {
    onResolve({ kind: 'rollback' });
    return;
  }
  setFlow({ next: 'rollbackFrontend' });
  dispatch({ kind: 'push', screen: { kind: 'artifactApp' } });
}

/** "Deploy frontend from artifact" and "Rollback -> frontend" both pick app
 * then env, with no sourceRef or build step — resolve straight to the leaf once
 * both are chosen. */
function onArtifactAppPick({ dispatch, setFlow }: SelectionFlowHandlerContext, id: string): void {
  setFlow((f) => ({ ...f, artifactApp: id as FrontendAppKey }));
  dispatch({ kind: 'push', screen: { kind: 'env' } });
}

function onEnvPick({ dispatch, flow, onResolve, setFlow }: SelectionFlowHandlerContext, key: string): void {
  // Only staging is provisioned (production rows render disabled); the ternary
  // already narrows to EnvKey, no cast needed.
  const envKey: EnvKey = key === 'production' ? 'production' : 'staging';
  setFlow((f) => ({ ...f, envKey }));
  if (flow.next === 'deployArtifact' || flow.next === 'rollbackFrontend') {
    if (flow.artifactApp) onResolve({ kind: flow.next, app: flow.artifactApp, envKey });
    return;
  }
  if (flow.next === 'build') dispatch({ kind: 'push', screen: { kind: 'buildTargets' } });
  else if (flow.next === 'migrate') dispatch({ kind: 'push', screen: { kind: 'confirm' } });
  else dispatch({ kind: 'push', screen: { kind: 'deployPlan' } });
}

function onDeployPlanPick({ dispatch, setFlow }: SelectionFlowHandlerContext, plan: DeployPlan): void {
  setFlow((f) => ({ ...f, plan }));
  dispatch({ kind: 'push', screen: { kind: 'confirm' } });
}

function onBuildTargetsPick({ flow, onResolve }: SelectionFlowHandlerContext, targets: BuildTargetKey[]): void {
  if (!flow.sourceRef || !flow.envKey) return; // unreachable: buildTargets only follows env resolution
  onResolve({ kind: 'build', sourceRef: flow.sourceRef, targets, envKey: flow.envKey });
}

function onConfirm({ flow, onResolve }: SelectionFlowHandlerContext): void {
  if (!flow.sourceRef) return; // unreachable: confirm only follows sourceRef resolution
  const plan = flow.next === 'migrate'
    ? { deployBackend: false, runMigrate: true, frontends: [] as FrontendAppKey[] }
    : flow.plan;
  if (!plan) return; // unreachable: deploy always gathers a plan first
  onResolve({ kind: flow.next === 'migrate' ? 'migrate' : 'deploy', sourceRef: flow.sourceRef, plan });
}

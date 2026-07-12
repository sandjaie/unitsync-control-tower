/**
 * File: cli/src/ui/shell/selection-types.ts
 * Purpose: Shared data contracts for the unified shell selection flow. These
 *   are the only values the Ink selection app carries between screens or hands
 *   back to the outer runShell loop.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx, cli/src/ui/shell/Shell.tsx, cli/src/ui/shell/dispatch-resolved-action.ts, cli/src/ui/shell/selection-flow-handlers.ts, cli/src/ui/shell/selection-helpers.ts, cli/src/ui/shell/use-selection-effects.ts, cli/src/ui/shell/use-selection-flow.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import type { BuildTargetKey } from '../../../../backend/src/commands/build.js';
import type { EnvKey, FrontendAppKey } from '../../../../backend/src/config/environments.js';
import type { SourceRef } from '../../../../backend/src/build/source-ref.js';
import type { Screen } from './screen-stack.js';

/** What a completed selection flow hands back to the runShell loop. */
export type ResolvedAction =
  | { readonly kind: 'quit' }
  | { readonly kind: 'status' | 'logs' | 'doctor' | 'rollback' | 'prune' }
  | {
      readonly kind: 'build';
      readonly sourceRef: SourceRef;
      readonly targets: BuildTargetKey[];
      readonly envKey: EnvKey;
    }
  | {
      readonly kind: 'deploy' | 'migrate';
      readonly sourceRef: SourceRef;
      readonly plan: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] };
    }
  | {
      readonly kind: 'deployArtifact' | 'rollbackFrontend';
      readonly app: FrontendAppKey;
      readonly envKey: EnvKey;
    };

/** In-flight selection data threaded across screen pushes (the sourceRef
 * chosen so far, which leaf it feeds, and the deploy plan once gathered). */
export interface FlowState {
  readonly sourceRef?: SourceRef;
  readonly next?: 'build' | 'deploy' | 'migrate' | 'deployArtifact' | 'rollbackFrontend';
  readonly envKey?: EnvKey;
  readonly plan?: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] };
  readonly artifactApp?: FrontendAppKey;
}

/** Lets a caller outside Ink (runShell, once it already knows an artifact
 * picker came back empty) start the next runSelection round somewhere other
 * than the root menu — e.g. straight into the empty-artifact hand-off screen
 * with the app+env already known. */
export interface SelectionSeed {
  readonly screen: Screen;
  readonly flow: FlowState;
}

/**
 * File: cli/src/ui/deploy-view/deploy-state.ts
 * Purpose: Pure reducer for the live deploy view — folds the DeployEvent
 *   stream (from the reporter) into the DeployViewState the Ink panel
 *   renders: per-stage phase, the active sub-pane detail (bounded), the
 *   captured failure, the notes (incl. the forward-only migration-safety
 *   notice that MUST persist), and the terminal ok/tone. No Ink, no AWS, no
 *   timers — all deploy-view decision logic is HERE and unit-tested; the
 *   render layer stays thin (UCT-12).
 * Consumers: cli/src/ui/deploy-view/DeployView.tsx, cli/src/ui/deploy-view/run.ts
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import type { DeployStage, DeployEvent, NoteKind } from './reporter.js';

export type StagePhase = 'pending' | 'active' | 'done' | 'failed';

export interface StageView {
  readonly stage: DeployStage;
  readonly label: string;
  readonly phase: StagePhase;
  readonly summary?: string;
}

export interface DeployViewState {
  readonly stages: readonly StageView[];
  readonly activeStage: DeployStage | null;
  readonly activeDetail: readonly string[];
  readonly failure: { readonly stage: DeployStage; readonly message: string } | null;
  readonly notes: readonly { readonly kind: NoteKind; readonly lines: readonly string[] }[];
  readonly ok: boolean | null;
  readonly logLines: readonly string[];
}

export const STAGE_ORDER: readonly DeployStage[] = [
  'build', 'migration-plan', 'migration-safety', 'secret-preflight',
  'migrate', 'register', 'roll', 'verify', 'smoke', 'prune',
];

/**
 * The stage that marks a successful run as terminal. Both success paths
 * (`deployBackend` after a green smoke, `migrateOnly` after a passing gate)
 * run `pruneAfterSuccess` LAST — it always emits `stageDone('prune', …)` — so
 * a `done` on `prune` with no failed stage is the reliable success signal.
 * Keying on it (rather than "every stage resolved") is what lets a real
 * backend-only run (never touches `migrate`) or a migrate-only run (never
 * touches register/roll/verify/smoke) reach `ok:true`: the stages a given run
 * never exercises stay `pending` and are treated as not-applicable, instead of
 * pinning the panel on "● deploying" forever. It also cannot flip mid-flight,
 * because `prune` is only ever `done` at the very end of the sequence.
 */
const TERMINAL_STAGE: DeployStage = 'prune';

const DETAIL_MAX = 8;

export const LOG_LINES_MAX = 500;

export const INITIAL_DEPLOY_STATE: DeployViewState = {
  stages: STAGE_ORDER.map((stage) => ({ stage, label: stage, phase: 'pending' })),
  activeStage: null,
  activeDetail: [],
  failure: null,
  notes: [],
  ok: null,
  logLines: [],
};

function setStage(
  stages: readonly StageView[],
  stage: DeployStage,
  patch: Partial<StageView>,
): readonly StageView[] {
  return stages.map((s) => (s.stage === stage ? { ...s, ...patch } : s));
}

export function reduceDeployEvent(state: DeployViewState, event: DeployEvent): DeployViewState {
  switch (event.t) {
    case 'start':
      return {
        ...state,
        stages: setStage(state.stages, event.stage, { label: event.label, phase: 'active' }),
        activeStage: event.stage,
        activeDetail: [],
      };
    case 'progress':
      // A one-line progress detail replaces the buffer's tail; kept simple —
      // the sub-pane shows the latest line plus any streamed detail lines.
      return { ...state, activeDetail: [...state.activeDetail, event.detail].slice(-DETAIL_MAX) };
    case 'detail':
      return { ...state, activeDetail: event.lines.slice(-DETAIL_MAX) };
    case 'done': {
      const stages = setStage(state.stages, event.stage, { phase: 'done', summary: event.summary });
      // Terminal success is keyed on the LAST stage (prune), not on every
      // stage resolving — a real run only exercises a subset (a backend-only
      // deploy never emits `migrate`; a migrate-only run never emits
      // register/roll/verify/smoke), so those stay `pending` and must be read
      // as not-applicable rather than as "still deploying". A prune `done`
      // with no failed stage is the reliable, non-premature success marker.
      const anyFailed = stages.some((s) => s.phase === 'failed');
      const reachedTerminal = event.stage === TERMINAL_STAGE;
      return {
        ...state,
        stages,
        activeStage: state.activeStage === event.stage ? null : state.activeStage,
        activeDetail: state.activeStage === event.stage ? [] : state.activeDetail,
        ok: reachedTerminal && !anyFailed ? true : state.ok,
      };
    }
    case 'failed':
      return {
        ...state,
        stages: setStage(state.stages, event.stage, { phase: 'failed', summary: event.message }),
        activeStage: null,
        activeDetail: [],
        failure: { stage: event.stage, message: event.message },
        ok: false,
      };
    case 'note':
      return { ...state, notes: [...state.notes, { kind: event.kind, lines: event.lines }] };
    case 'log':
      return { ...state, logLines: [...state.logLines, event.line].slice(-LOG_LINES_MAX) };
    default:
      return state; // total: unknown events are no-ops
  }
}

/** Border-color beacon: alarm on any failure, good once the deploy has
 * succeeded, else deploying. */
export function deployTone(state: DeployViewState): 'good' | 'deploying' | 'alarm' {
  if (state.ok === false || state.failure) return 'alarm';
  if (state.ok === true) return 'good';
  return 'deploying';
}

/** True once the deploy has reached a terminal state (all resolved, or a
 * failure captured). */
export function deployDone(state: DeployViewState): boolean {
  return state.ok !== null;
}

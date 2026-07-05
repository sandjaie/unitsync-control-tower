/**
 * File: src/ui/deploy-view/deploy-state.ts
 * Purpose: Pure reducer for the live deploy view — folds the DeployEvent
 *   stream (from the reporter) into the DeployViewState the Ink panel
 *   renders: per-stage phase, the active sub-pane detail (bounded), the
 *   captured failure, the notes (incl. the forward-only migration-safety
 *   notice that MUST persist), and the terminal ok/tone. No Ink, no AWS, no
 *   timers — all deploy-view decision logic is HERE and unit-tested; the
 *   render layer stays thin (UCT-12).
 * Consumers: the DeployView Ink render + runDeployView (wired in later tasks),
 *   plus tests. No src importers yet — this reducer is introduced first.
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
}

export const STAGE_ORDER: readonly DeployStage[] = [
  'build', 'migrate', 'register', 'roll', 'verify', 'smoke', 'prune',
];

const DETAIL_MAX = 8;

export const INITIAL_DEPLOY_STATE: DeployViewState = {
  stages: STAGE_ORDER.map((stage) => ({ stage, label: stage, phase: 'pending' })),
  activeStage: null,
  activeDetail: [],
  failure: null,
  notes: [],
  ok: null,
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
      const allResolved = stages.every((s) => s.phase === 'done' || s.phase === 'failed');
      const anyFailed = stages.some((s) => s.phase === 'failed');
      return {
        ...state,
        stages,
        activeStage: state.activeStage === event.stage ? null : state.activeStage,
        activeDetail: state.activeStage === event.stage ? [] : state.activeDetail,
        ok: allResolved ? !anyFailed : state.ok,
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

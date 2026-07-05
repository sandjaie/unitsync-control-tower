/**
 * File: src/ui/deploy-view/reporter.ts
 * Purpose: The DeployReporter seam that decouples the deploy UI from the
 *   deploy LOGIC. deployBackend/migrateOnly/build emit typed stage events to
 *   an injected reporter instead of calling clack inline, so the same
 *   sequence can drive either today's clack output (clackReporter — the
 *   default, byte-for-byte unchanged, used for --ci/non-TTY) or the live Ink
 *   panel (inkDeployReporter, ui/deploy-view/run.ts). silentReporter is the
 *   no-op test/headless default; captureReporter records events for tests.
 * Consumers: commands/deploy.ts, commands/build.ts, index.ts,
 *   ui/deploy-view/deploy-state.ts, ui/deploy-view/run.ts, tests.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import * as p from '@clack/prompts';

export type DeployStage = 'build' | 'migrate' | 'register' | 'roll' | 'verify' | 'smoke' | 'prune';
export type NoteKind = 'migration-safety' | 'info' | 'warn';

export interface DeployReporter {
  stageStart(stage: DeployStage, label: string): void;
  stageProgress(stage: DeployStage, detail: string): void;
  stageDetail(stage: DeployStage, lines: readonly string[]): void;
  stageDone(stage: DeployStage, summary: string): void;
  stageFailed(stage: DeployStage, message: string): void;
  note(kind: NoteKind, lines: readonly string[]): void;
}

export type DeployEvent =
  | { readonly t: 'start'; readonly stage: DeployStage; readonly label: string }
  | { readonly t: 'progress'; readonly stage: DeployStage; readonly detail: string }
  | { readonly t: 'detail'; readonly stage: DeployStage; readonly lines: readonly string[] }
  | { readonly t: 'done'; readonly stage: DeployStage; readonly summary: string }
  | { readonly t: 'failed'; readonly stage: DeployStage; readonly message: string }
  | { readonly t: 'note'; readonly kind: NoteKind; readonly lines: readonly string[] };

export function silentReporter(): DeployReporter {
  return {
    stageStart() {},
    stageProgress() {},
    stageDetail() {},
    stageDone() {},
    stageFailed() {},
    note() {},
  };
}

export function captureReporter(): { reporter: DeployReporter; events: DeployEvent[] } {
  const events: DeployEvent[] = [];
  const reporter: DeployReporter = {
    stageStart: (stage, label) => events.push({ t: 'start', stage, label }),
    stageProgress: (stage, detail) => events.push({ t: 'progress', stage, detail }),
    stageDetail: (stage, lines) => events.push({ t: 'detail', stage, lines }),
    stageDone: (stage, summary) => events.push({ t: 'done', stage, summary }),
    stageFailed: (stage, message) => events.push({ t: 'failed', stage, message }),
    note: (kind, lines) => events.push({ t: 'note', kind, lines }),
  };
  return { reporter, events };
}

const NOTE_TITLE: Record<NoteKind, string> = {
  'migration-safety': 'Migration Safety',
  info: 'Info',
  warn: 'Warning',
};

/**
 * Reproduces today's exact clack output: one spinner per stage. Kept as the
 * DEFAULT and the only reporter for --ci/non-TTY, so command-mode behavior
 * is unchanged. `note('migration-safety', …)` renders the same p.note the
 * current deploy.ts prints.
 */
export function clackReporter(): DeployReporter {
  const spinners = new Map<DeployStage, ReturnType<typeof p.spinner>>();
  return {
    stageStart(stage, label) {
      const s = p.spinner();
      s.start(label);
      spinners.set(stage, s);
    },
    stageProgress(stage, detail) {
      spinners.get(stage)?.message(detail);
    },
    stageDetail(stage, lines) {
      if (lines.length > 0) spinners.get(stage)?.message(lines.join('\n'));
    },
    stageDone(stage, summary) {
      spinners.get(stage)?.stop(summary);
      spinners.delete(stage);
    },
    stageFailed(stage, message) {
      const s = spinners.get(stage);
      if (s) {
        s.stop(message, 1);
        spinners.delete(stage);
      } else {
        p.log.error(message);
      }
    },
    note(kind, lines) {
      if (kind === 'warn') p.log.warn(lines.join('\n'));
      else p.note(lines.join('\n'), NOTE_TITLE[kind]);
    },
  };
}

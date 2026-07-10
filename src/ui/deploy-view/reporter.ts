/**
 * File: src/ui/deploy-view/reporter.ts
 * Purpose: The DeployReporter seam that decouples the deploy UI from the
 *   deploy LOGIC. deployBackend/migrateOnly/build emit typed stage events to
 *   an injected reporter instead of calling clack inline, so the same
 *   sequence can drive either today's clack output (clackReporter — the
 *   default, byte-for-byte unchanged, used for --ci/non-TTY) or the live Ink
 *   panel (inkDeployReporter, ui/deploy-view/run.ts). silentReporter is the
 *   no-op test/headless default; captureReporter records events for tests.
 * Consumers: commands/deploy.ts, commands/build.ts,
 *   commands/deploy-frontend.ts, commands/deploy-orchestration.ts,
 *   commands/rollback.ts, index.ts, ui/deploy-view/deploy-state.ts,
 *   ui/deploy-view/run.ts, tests, ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import * as p from '@clack/prompts';

export type DeployStage = 'build' | 'sync' | 'invalidate' | 'secret-preflight' | 'migrate' | 'register' | 'roll' | 'verify' | 'smoke' | 'prune';
export type NoteKind = 'migration-safety' | 'info' | 'warn';

export interface DeployReporter {
  stageStart(stage: DeployStage, label: string): void;
  stageProgress(stage: DeployStage, detail: string): void;
  stageDetail(stage: DeployStage, lines: readonly string[]): void;
  stageDone(stage: DeployStage, summary: string): void;
  stageFailed(stage: DeployStage, message: string): void;
  note(kind: NoteKind, lines: readonly string[]): void;
  stageLog(stage: DeployStage, line: string): void;
}

export type DeployEvent =
  | { readonly t: 'start'; readonly stage: DeployStage; readonly label: string }
  | { readonly t: 'progress'; readonly stage: DeployStage; readonly detail: string }
  | { readonly t: 'detail'; readonly stage: DeployStage; readonly lines: readonly string[] }
  | { readonly t: 'done'; readonly stage: DeployStage; readonly summary: string }
  | { readonly t: 'failed'; readonly stage: DeployStage; readonly message: string }
  | { readonly t: 'note'; readonly kind: NoteKind; readonly lines: readonly string[] }
  | { readonly t: 'log'; readonly stage: DeployStage; readonly line: string };

export function silentReporter(): DeployReporter {
  return {
    stageStart() {},
    stageProgress() {},
    stageDetail() {},
    stageDone() {},
    stageFailed() {},
    note() {},
    stageLog() {},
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
    stageLog(stage, line) { events.push({ t: 'log', stage, line }); },
  };
  return { reporter, events };
}

const NOTE_TITLE: Record<NoteKind, string> = {
  'migration-safety': 'Migration Safety',
  info: 'Info',
  warn: 'Warning',
};

/** A clack-like spinner handle — the subset of `p.spinner()` the reporter uses. */
export interface ClackSpinner {
  start(message?: string): void;
  stop(message?: string, code?: number): void;
  message(message?: string): void;
}

/**
 * The exact clack surface clackReporter drives. Defaults to `@clack/prompts`
 * in production; a test injects a spy to PIN the command-mode output (the
 * byte-for-byte safety boundary) without depending on TTY-specific ANSI —
 * `@clack/prompts` is an ESM namespace whose exports can't be monkey-patched.
 */
export interface ClackSurface {
  spinner(): ClackSpinner;
  note(message: string, title?: string): void;
  log: {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
  };
}

const defaultClack: ClackSurface = {
  spinner: () => p.spinner(),
  note: (message, title) => p.note(message, title),
  log: {
    info: (message) => p.log.info(message),
    warn: (message) => p.log.warn(message),
    error: (message) => p.log.error(message),
  },
};

/**
 * Reproduces today's exact clack output: one spinner per stage. Kept as the
 * DEFAULT and the only reporter for --ci/non-TTY, so command-mode behavior
 * is unchanged. `note('migration-safety', …)` renders the same p.note the
 * current deploy.ts prints. The clack surface is injectable ONLY so a test can
 * pin the emitted calls; production always uses the real `@clack/prompts`.
 */
export function clackReporter(clack: ClackSurface = defaultClack): DeployReporter {
  const spinners = new Map<DeployStage, ClackSpinner>();
  return {
    stageStart(stage, label) {
      // The prune stage was never a spinner on develop — it printed a single
      // p.log.info line only when something was pruned (see stageDone below).
      // Keep it spinner-free so command-mode/--ci/non-TTY output stays
      // byte-for-byte unchanged.
      if (stage === 'prune') return;
      const s = clack.spinner();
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
      if (stage === 'prune') {
        // Develop's pruneAfterSuccess: one p.log.info when total > 0, silent
        // when total === 0 (signalled here by an empty summary).
        if (summary) clack.log.info(summary);
        return;
      }
      spinners.get(stage)?.stop(summary);
      spinners.delete(stage);
    },
    stageFailed(stage, message) {
      const s = spinners.get(stage);
      if (s) {
        s.stop(message, 1);
        spinners.delete(stage);
      } else {
        clack.log.error(message);
      }
    },
    note(kind, lines) {
      if (kind === 'warn') clack.log.warn(lines.join('\n'));
      else clack.note(lines.join('\n'), NOTE_TITLE[kind]);
    },
    stageLog(_stage, line) { process.stdout.write(line + '\n'); },
  };
}

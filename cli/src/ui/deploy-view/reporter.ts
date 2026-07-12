/**
 * File: cli/src/ui/deploy-view/reporter.ts
 * Purpose: Clack renderer for the backend's UI-neutral deploy reporter contract.
 * Consumers: cli/src/commands/rollback.ts, cli/src/commands/run-action-handlers.ts, cli/src/ui/deploy-view/deploy-state.ts, cli/src/ui/deploy-view/run.ts, cli/src/ui/shell/run-build-leaf.ts, cli/src/ui/shell/run-deploy-from-artifact.ts
 * Feature: UnitSync control tower fallback CLI.
 */

import * as p from '@clack/prompts';
import {
  captureReporter,
  silentReporter,
  type DeployEvent,
  type DeployReporter,
  type DeployStage,
  type NoteKind,
} from '../../../../backend/src/reporter.js';

export {
  captureReporter,
  silentReporter,
  type DeployEvent,
  type DeployReporter,
  type DeployStage,
  type NoteKind,
};

const NOTE_TITLE: Record<NoteKind, string> = {
  'migration-safety': 'Migration Safety',
  info: 'Info',
  warn: 'Warning',
};

interface ClackSpinner {
  start(message?: string): void;
  stop(message?: string, code?: number): void;
  message(message?: string): void;
}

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

export function clackReporter(clack: ClackSurface = defaultClack): DeployReporter {
  const spinners = new Map<DeployStage, ClackSpinner>();
  return {
    stageStart(stage, label) {
      if (stage === 'prune') return;
      const spinner = clack.spinner();
      spinner.start(label);
      spinners.set(stage, spinner);
    },
    stageProgress(stage, detail) {
      spinners.get(stage)?.message(detail);
    },
    stageDetail(stage, lines) {
      if (lines.length > 0) spinners.get(stage)?.message(lines.join('\n'));
    },
    stageDone(stage, summary) {
      if (stage === 'prune') {
        if (summary) clack.log.info(summary);
        return;
      }
      spinners.get(stage)?.stop(summary);
      spinners.delete(stage);
    },
    stageFailed(stage, message) {
      const spinner = spinners.get(stage);
      if (spinner) {
        spinner.stop(message, 1);
        spinners.delete(stage);
      } else {
        clack.log.error(message);
      }
    },
    note(kind, lines) {
      if (kind === 'warn') clack.log.warn(lines.join('\n'));
      else clack.note(lines.join('\n'), NOTE_TITLE[kind]);
    },
    stageLog(_stage, line) {
      process.stdout.write(`${line}\n`);
    },
  };
}

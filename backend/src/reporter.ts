/**
 * File: backend/src/reporter.ts
 * Purpose: UI-neutral deployment progress contract shared by web and CLI.
 * Consumers: backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts, backend/src/commands/deploy-orchestration.ts, backend/src/commands/deploy-stages.ts, backend/src/commands/deploy.ts, backend/src/commands/migration-safety.ts, backend/src/control-tower.ts, cli/src/ui/deploy-view/reporter.ts
 * Feature: UnitSync control tower shared backend.
 */

export type DeployStage =
  | 'build'
  | 'preflight'
  | 'download'
  | 'sync'
  | 'invalidate'
  | 'migration-plan'
  | 'migration-safety'
  | 'secret-preflight'
  | 'migrate'
  | 'register'
  | 'roll'
  | 'verify'
  | 'smoke'
  | 'prune';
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
    stageLog: (stage, line) => events.push({ t: 'log', stage, line }),
  };
  return { reporter, events };
}

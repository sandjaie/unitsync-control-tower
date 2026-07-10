import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  captureReporter, clackReporter, silentReporter, type ClackSurface,
} from '../cli/src/ui/deploy-view/reporter.js';

describe('captureReporter', () => {
  it('records each reporter call as a typed DeployEvent in order', () => {
    const { reporter, events } = captureReporter();
    reporter.stageStart('migrate', 'Running Flyway migration (hard gate)');
    reporter.stageProgress('migrate', 'waiting for task');
    reporter.stageDone('migrate', 'Migration applied ✔');
    reporter.note('migration-safety', ['DB is forward-only.']);
    reporter.stageFailed('smoke', 'Smoke failed');
    assert.deepEqual(events, [
      { t: 'start', stage: 'migrate', label: 'Running Flyway migration (hard gate)' },
      { t: 'progress', stage: 'migrate', detail: 'waiting for task' },
      { t: 'done', stage: 'migrate', summary: 'Migration applied ✔' },
      { t: 'note', kind: 'migration-safety', lines: ['DB is forward-only.'] },
      { t: 'failed', stage: 'smoke', message: 'Smoke failed' },
    ]);
  });
});

describe('silentReporter', () => {
  it('accepts every call and does nothing (the safe test/headless default)', () => {
    const r = silentReporter();
    assert.doesNotThrow(() => {
      r.stageStart('roll', 'x');
      r.stageDetail('roll', ['a', 'b']);
      r.stageDone('roll', 'ok');
      r.note('info', ['hi']);
    });
  });
});

/**
 * Regression guard (PR #34, Codex P2): the build helpers now always pipe
 * docker/npm output through onLine → reporter.stageLog. `uct build` and the
 * shell's Build leaf must therefore pass a reporter whose stageLog is VISIBLE
 * (clackReporter → stdout) — the silent default would drop every build line and
 * a failing build would go dark. These pin the two reporters' stageLog contract.
 */
describe('stageLog visibility contract', () => {
  it('clackReporter.stageLog writes the line to stdout (build output stays visible)', () => {
    const written: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    (process.stdout as unknown as { write: (s: string) => boolean }).write = (s: string) => {
      written.push(s);
      return true;
    };
    try {
      clackReporter().stageLog('build', '=> [build 3/5] npm ci');
    } finally {
      (process.stdout as unknown as { write: typeof orig }).write = orig;
    }
    assert.ok(
      written.some((s) => s.includes('=> [build 3/5] npm ci')),
      'clackReporter.stageLog must write build lines to stdout',
    );
  });

  it('silentReporter.stageLog drops the line (so it must NOT be used for uct build)', () => {
    const written: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    (process.stdout as unknown as { write: (s: string) => boolean }).write = (s: string) => {
      written.push(s);
      return true;
    };
    try {
      silentReporter().stageLog('build', 'this line is dropped');
    } finally {
      (process.stdout as unknown as { write: typeof orig }).write = orig;
    }
    assert.equal(written.length, 0);
  });
});

/**
 * clackReporter is the ONLY reporter used for command-mode / --ci / non-TTY —
 * the byte-for-byte safety boundary the spec calls sacred. These tests pin its
 * output as a sequence of semantic clack calls (spinner start/stop/message,
 * log.info/warn/error, note) so a regression that changes the --ci output
 * fails here instead of shipping. We inject a spy ClackSurface (the seam
 * clackReporter accepts) rather than diffing TTY-specific ANSI.
 */
describe('clackReporter (command-mode output pin)', () => {
  // A spy ClackSurface records every call as an ordered semantic line, so we
  // pin the command-mode output without depending on TTY-specific ANSI.
  function spyClack(): { clack: ClackSurface; log: string[] } {
    const log: string[] = [];
    const clack: ClackSurface = {
      spinner: () => ({
        start: (msg?: string) => void log.push(`spinner.start:${msg ?? ''}`),
        stop: (msg?: string, code?: number) =>
          void log.push(`spinner.stop:${msg ?? ''}${code ? `:${code}` : ''}`),
        message: (msg?: string) => void log.push(`spinner.message:${msg ?? ''}`),
      }),
      note: (message: string, title?: string) => void log.push(`note:${title ?? ''}:${message}`),
      log: {
        info: (msg: string) => void log.push(`log.info:${msg}`),
        warn: (msg: string) => void log.push(`log.warn:${msg}`),
        error: (msg: string) => void log.push(`log.error:${msg}`),
      },
    };
    return { clack, log };
  }

  it('maps a happy-path stage sequence to one spinner per stage; prune stays a plain info line', () => {
    const { clack, log } = spyClack();
    const r = clackReporter(clack);
    r.stageStart('register', 'Registering backend task-definition revision');
    r.stageDone('register', 'Registered be:42 ✔');
    r.stageStart('roll', 'Rolling ECS service (circuit breaker: rollback on /healthz failure)');
    r.stageProgress('roll', 'Rollout +0s · …');
    r.stageDone('roll', 'Rollout converged');
    r.stageStart('verify', 'Verifying rollout settled');
    r.stageDone('verify', 'Settled on be:42');
    r.stageStart('smoke', 'Smoke test (/healthz + /readyz)');
    r.stageProgress('smoke', 'healthz 200   readyz 200');
    r.stageDone('smoke', 'healthz 200   readyz 200');
    // prune with something pruned -> a single p.log.info, NO spinner
    r.stageStart('prune', 'Pruning stale task-definition revisions');
    r.stageDone('prune', 'Pruned 3 stale task-definition revision(s); kept newest 20 per family.');

    assert.deepEqual(log, [
      'spinner.start:Registering backend task-definition revision',
      'spinner.stop:Registered be:42 ✔',
      'spinner.start:Rolling ECS service (circuit breaker: rollback on /healthz failure)',
      'spinner.message:Rollout +0s · …',
      'spinner.stop:Rollout converged',
      'spinner.start:Verifying rollout settled',
      'spinner.stop:Settled on be:42',
      'spinner.start:Smoke test (/healthz + /readyz)',
      'spinner.message:healthz 200   readyz 200',
      'spinner.stop:healthz 200   readyz 200',
      'log.info:Pruned 3 stale task-definition revision(s); kept newest 20 per family.',
    ]);
  });

  it('emits NOTHING for a no-op prune (total === 0), matching develop', () => {
    const { clack, log } = spyClack();
    const r = clackReporter(clack);
    r.stageStart('prune', 'Pruning stale task-definition revisions');
    r.stageDone('prune', ''); // empty summary = "nothing pruned" signal
    assert.deepEqual(log, []); // no spinner, no info line — byte-for-byte silence
  });

  it('does NOT run two concurrent spinners on the non-stabilised roll→verify transition', () => {
    // The degraded slow-converge path closes the roll spinner (stageDone) before
    // starting the verify spinner — never two live spinners at once.
    const { clack, log } = spyClack();
    const r = clackReporter(clack);
    r.stageStart('roll', 'Rolling ECS service (circuit breaker: rollback on /healthz failure)');
    r.stageProgress('roll', 'Rollout watch ended: timeout');
    r.stageDone('roll', 'Rollout did not cleanly converge — checking settled state');
    r.stageStart('verify', 'Verifying rollout settled');
    r.stageDone('verify', 'Settled on be:42');
    assert.deepEqual(log, [
      'spinner.start:Rolling ECS service (circuit breaker: rollback on /healthz failure)',
      'spinner.message:Rollout watch ended: timeout',
      'spinner.stop:Rollout did not cleanly converge — checking settled state',
      'spinner.start:Verifying rollout settled',
      'spinner.stop:Settled on be:42',
    ]);
  });

  it('stops the failing stage spinner with exit code 1 (stageFailed on a live stage)', () => {
    const { clack, log } = spyClack();
    const r = clackReporter(clack);
    r.stageStart('migrate', 'Running Flyway migration (hard gate)');
    r.stageFailed('migrate', 'Migration FAILED (exit 1) — rollout aborted.');
    assert.deepEqual(log, [
      'spinner.start:Running Flyway migration (hard gate)',
      'spinner.stop:Migration FAILED (exit 1) — rollout aborted.:1',
    ]);
  });

  it('renders a stageFailed with no live spinner as a p.log.error (verify-stage error path)', () => {
    // The verify-stage failures in deploy.ts can fire a second stageFailed after
    // the verify spinner was already stopped — that surfaces as p.log.error.
    const { clack, log } = spyClack();
    const r = clackReporter(clack);
    r.stageFailed('verify', 'Could not verify the rollout settled: throttled.');
    assert.deepEqual(log, ['log.error:Could not verify the rollout settled: throttled.']);
  });

  it('renders the migration-safety note as p.note titled "Migration Safety"', () => {
    const { clack, log } = spyClack();
    const r = clackReporter(clack);
    r.note('migration-safety', ['DB migration already succeeded; the app is on be:42.', 'forward-only.']);
    assert.deepEqual(log, [
      'note:Migration Safety:DB migration already succeeded; the app is on be:42.\nforward-only.',
    ]);
  });

  it('renders a warn note as p.log.warn (prune-failure path is non-fatal)', () => {
    const { clack, log } = spyClack();
    const r = clackReporter(clack);
    r.note('warn', ['Deploy succeeded, but task-definition pruning failed: boom']);
    assert.deepEqual(log, ['log.warn:Deploy succeeded, but task-definition pruning failed: boom']);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { captureReporter, silentReporter } from '../src/ui/deploy-view/reporter.js';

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

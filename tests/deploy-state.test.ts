import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeployEvent } from '../cli/src/ui/deploy-view/reporter.js';
import { captureReporter } from '../cli/src/ui/deploy-view/reporter.js';
import {
  reduceDeployEvent, deployTone, deployDone,
  INITIAL_DEPLOY_STATE, STAGE_ORDER, type DeployViewState,
} from '../cli/src/ui/deploy-view/deploy-state.js';

const run = (events: DeployEvent[]): DeployViewState =>
  events.reduce(reduceDeployEvent, INITIAL_DEPLOY_STATE);
const phaseOf = (s: DeployViewState, stage: string) =>
  s.stages.find((x) => x.stage === stage)?.phase;

describe('reduceDeployEvent', () => {
  it('starts every stage pending, in canonical order', () => {
    assert.deepEqual(INITIAL_DEPLOY_STATE.stages.map((s) => s.stage), STAGE_ORDER);
    assert.ok(INITIAL_DEPLOY_STATE.stages.every((s) => s.phase === 'pending'));
    assert.equal(INITIAL_DEPLOY_STATE.ok, null);
  });

  it('start marks a stage active (and sets it as the active stage)', () => {
    const s = run([{ t: 'start', stage: 'migrate', label: 'Migrating' }]);
    assert.equal(phaseOf(s, 'migrate'), 'active');
    assert.equal(s.activeStage, 'migrate');
    assert.equal(s.stages.find((x) => x.stage === 'migrate')?.label, 'Migrating');
  });

  it('done marks a stage done with its summary and clears active detail', () => {
    const s = run([
      { t: 'start', stage: 'migrate', label: 'Migrating' },
      { t: 'detail', stage: 'migrate', lines: ['x'] },
      { t: 'done', stage: 'migrate', summary: 'Migration applied ✔' },
    ]);
    assert.equal(phaseOf(s, 'migrate'), 'done');
    assert.equal(s.stages.find((x) => x.stage === 'migrate')?.summary, 'Migration applied ✔');
    assert.deepEqual(s.activeDetail, []); // detail cleared when the stage completes
  });

  it('detail replaces the active sub-pane buffer, bounded to the newest lines', () => {
    const many = Array.from({ length: 20 }, (_, i) => `line${i}`);
    const s = run([
      { t: 'start', stage: 'roll', label: 'Rolling' },
      { t: 'detail', stage: 'roll', lines: many },
    ]);
    assert.ok(s.activeDetail.length <= 8);
    assert.equal(s.activeDetail.at(-1), 'line19'); // keeps the newest
  });

  it('failed marks the stage failed, records the failure, sets ok=false', () => {
    const s = run([
      { t: 'start', stage: 'verify', label: 'Verifying' },
      { t: 'failed', stage: 'verify', message: 'circuit breaker rolled back' },
    ]);
    assert.equal(phaseOf(s, 'verify'), 'failed');
    assert.deepEqual(s.failure, { stage: 'verify', message: 'circuit breaker rolled back' });
    assert.equal(s.ok, false);
    assert.equal(deployDone(s), true);
  });

  it('a full success sequence ends ok=true with prune done', () => {
    const stages = [
      'build', 'migration-plan', 'migration-safety', 'secret-preflight',
      'migrate', 'register', 'roll', 'verify', 'smoke', 'prune',
    ] as const;
    const s = run(stages.flatMap((stage) => [
      { t: 'start', stage, label: stage },
      { t: 'done', stage, summary: `${stage} ok` },
    ]));
    assert.ok(s.stages.every((x) => x.phase === 'done'));
    assert.equal(s.ok, true);
    assert.equal(deployDone(s), true);
  });

  it('a backend-only success (no migrate) still reaches ok=true', () => {
    // A real `uct deploy --skip-migrate` (runMigrate:false) never emits the
    // migrate stage; it must NOT leave the panel stuck on "● deploying".
    const stages = ['build', 'secret-preflight', 'register', 'roll', 'verify', 'smoke', 'prune'] as const;
    const s = run(stages.flatMap((stage) => [
      { t: 'start', stage, label: stage },
      { t: 'done', stage, summary: `${stage} ok` },
    ]));
    assert.equal(phaseOf(s, 'migrate'), 'pending'); // never exercised
    assert.equal(s.ok, true);
    assert.equal(deployTone(s), 'good');
    assert.equal(deployDone(s), true);
  });

  it('a migrate-only success (no register/roll/verify/smoke) still reaches ok=true', () => {
    // `uct migrate` runs only the gate + prune; the backend stages never fire.
    const stages = ['build', 'migrate', 'prune'] as const;
    const s = run(stages.flatMap((stage) => [
      { t: 'start', stage, label: stage },
      { t: 'done', stage, summary: `${stage} ok` },
    ]));
    for (const stage of ['register', 'roll', 'verify', 'smoke'] as const) {
      assert.equal(phaseOf(s, stage), 'pending');
    }
    assert.equal(s.ok, true);
    assert.equal(deployTone(s), 'good');
  });

  it('a slow-converge-but-settled success reaches ok=true even with roll left non-done', () => {
    // The degraded slow-converge path keeps roll active (never emits done:roll)
    // until verify decides — the panel must still settle green once prune done.
    const s = run([
      { t: 'start', stage: 'build', label: 'build' }, { t: 'done', stage: 'build', summary: 'b' },
      { t: 'start', stage: 'register', label: 'register' }, { t: 'done', stage: 'register', summary: 'r' },
      { t: 'start', stage: 'roll', label: 'roll' },
      { t: 'progress', stage: 'roll', detail: 'checking settled state' },
      { t: 'start', stage: 'verify', label: 'verify' }, { t: 'done', stage: 'verify', summary: 'v' },
      { t: 'start', stage: 'smoke', label: 'smoke' }, { t: 'done', stage: 'smoke', summary: 's' },
      { t: 'start', stage: 'prune', label: 'prune' }, { t: 'done', stage: 'prune', summary: 'p' },
    ]);
    assert.equal(s.ok, true);
    assert.equal(deployTone(s), 'good');
  });

  it('does not flip ok=true mid-flight before the terminal (prune) stage is done', () => {
    // Between a done stage and the next start there is a window where every
    // STARTED stage is done — ok must NOT flash true there (only prune-done is
    // the terminal marker).
    const s = run([
      { t: 'start', stage: 'build', label: 'build' }, { t: 'done', stage: 'build', summary: 'b' },
      { t: 'start', stage: 'register', label: 'register' }, { t: 'done', stage: 'register', summary: 'r' },
    ]);
    assert.equal(s.ok, null);
    assert.equal(deployTone(s), 'deploying');
  });

  it('captures notes in order (the migration-safety notice must survive)', () => {
    const s = run([{ t: 'note', kind: 'migration-safety', lines: ['forward only'] }]);
    assert.deepEqual(s.notes, [{ kind: 'migration-safety', lines: ['forward only'] }]);
  });

  it('a NON-fatal prune failure (warn note + prune done) still reaches terminal success', () => {
    // Regression (Codex review): prune failing after a successful deploy must
    // still emit prune-done so the panel reaches its terminal success state —
    // otherwise it sits amber forever while the result/audit say success. The
    // warn note is captured so the render layer can surface it.
    const upToSmoke = ['build', 'migrate', 'register', 'roll', 'verify', 'smoke'] as const;
    const events: DeployEvent[] = [
      ...upToSmoke.flatMap((stage): DeployEvent[] => [
        { t: 'start', stage, label: stage },
        { t: 'done', stage, summary: stage },
      ]),
      { t: 'start', stage: 'prune', label: 'prune' },
      { t: 'note', kind: 'warn', lines: ['pruning failed: throttled'] },
      { t: 'done', stage: 'prune', summary: '' }, // non-fatal: prune done even though it failed
    ];
    const s = run(events);
    assert.equal(s.ok, true);
    assert.equal(deployTone(s), 'good');
    assert.ok(s.notes.some((n) => n.kind === 'warn' && n.lines[0]?.includes('pruning failed')));
  });

  it('is total — an unknown/out-of-order event is a no-op, never a throw', () => {
    assert.doesNotThrow(() =>
      run([{ t: 'done', stage: 'smoke', summary: 'x' }]), // done before start
    );
  });
});

describe('deployTone', () => {
  it('is deploying until terminal, good on success, alarm on failure', () => {
    assert.equal(deployTone(INITIAL_DEPLOY_STATE), 'deploying');
    const fail = run([{ t: 'failed', stage: 'roll', message: 'x' }]);
    assert.equal(deployTone(fail), 'alarm');
    // prune-done is the terminal success marker (both real success paths run
    // pruneAfterSuccess last), so once prune completes with no failure the
    // panel settles green — this is what fixes the "stuck on ● deploying"
    // terminal frame on backend-only/migrate-only runs.
    const ok = run([{ t: 'start', stage: 'prune', label: 'p' }, { t: 'done', stage: 'prune', summary: 'p' }]);
    assert.equal(deployTone(ok), 'good');
  });

  it('a failed stage keeps the tone alarm even if a later prune reports done', () => {
    const s = run([
      { t: 'failed', stage: 'smoke', message: 'smoke failed' },
      { t: 'start', stage: 'prune', label: 'p' },
      { t: 'done', stage: 'prune', summary: 'p' },
    ]);
    assert.equal(s.ok, false);
    assert.equal(deployTone(s), 'alarm');
  });
});

describe('deploy-state logLines', () => {
  it('reduces log events into capped logLines', () => {
    let s = INITIAL_DEPLOY_STATE;
    s = reduceDeployEvent(s, { t: 'log', stage: 'build', line: '=> [build 1/5] npm ci' });
    s = reduceDeployEvent(s, { t: 'log', stage: 'build', line: '=> [build 2/5] tsc' });
    assert.deepEqual(s.logLines, ['=> [build 1/5] npm ci', '=> [build 2/5] tsc']);
  });
});

describe('reporter.stageLog', () => {
  it('captureReporter records stageLog as a log event', () => {
    const { reporter, events } = captureReporter();
    reporter.stageLog('build', 'hello');
    assert.deepEqual(events, [{ t: 'log', stage: 'build', line: 'hello' }]);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeployEvent } from '../src/ui/deploy-view/reporter.js';
import {
  reduceDeployEvent, deployTone, deployDone,
  INITIAL_DEPLOY_STATE, STAGE_ORDER, type DeployViewState,
} from '../src/ui/deploy-view/deploy-state.js';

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
    const stages = ['build', 'migrate', 'register', 'roll', 'verify', 'smoke', 'prune'] as const;
    const s = run(stages.flatMap((stage) => [
      { t: 'start', stage, label: stage },
      { t: 'done', stage, summary: `${stage} ok` },
    ]));
    assert.ok(s.stages.every((x) => x.phase === 'done'));
    assert.equal(s.ok, true);
    assert.equal(deployDone(s), true);
  });

  it('captures notes in order (the migration-safety notice must survive)', () => {
    const s = run([{ t: 'note', kind: 'migration-safety', lines: ['forward only'] }]);
    assert.deepEqual(s.notes, [{ kind: 'migration-safety', lines: ['forward only'] }]);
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
    const ok = run([{ t: 'start', stage: 'prune', label: 'p' }, { t: 'done', stage: 'prune', summary: 'p' }]);
    // ok becomes true only when all real stages resolve; a lone prune-done is still deploying
    assert.equal(deployTone(ok), 'deploying');
  });
});

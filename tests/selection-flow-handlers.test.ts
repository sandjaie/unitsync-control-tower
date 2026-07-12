/**
 * File: tests/selection-flow-handlers.test.ts
 * Purpose: Unit coverage for interactive shell selection flow transitions.
 * Consumers: npm test
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSelectionFlowHandlers } from '../cli/src/ui/shell/selection-flow-handlers.js';
import type { FlowState, ResolvedAction } from '../cli/src/ui/shell/selection-types.js';
import type { StackAction } from '../cli/src/ui/shell/selection-helpers.js';
import { seedForEmptyArtifact } from '../cli/src/ui/shell/dispatch-resolved-action.js';

function harness(initial: FlowState = {}, usingLocalOverride = false) {
  const dispatches: StackAction[] = [];
  const resolved: ResolvedAction[] = [];
  let flow = initial;
  const ctx = {
    dispatch: (action: StackAction) => {
      dispatches.push(action);
    },
    get flow() {
      return flow;
    },
    localPath: '/tmp/unitsync-local',
    onResolve: (action: ResolvedAction) => {
      resolved.push(action);
    },
    setFlow: (update: FlowState | ((prev: FlowState) => FlowState)) => {
      flow = typeof update === 'function' ? update(flow) : update;
    },
    usingLocalOverride,
  };
  // Recreate handlers after each mutating call so `flow` matches the hook's
  // per-render factory (createSelectionFlowHandlers closes over ctx.flow).
  const run = <T>(fn: (h: ReturnType<typeof createSelectionFlowHandlers>) => T): T => {
    return fn(createSelectionFlowHandlers(ctx));
  };
  return {
    run,
    dispatches,
    resolved,
    get flow() {
      return flow;
    },
  };
}

describe('createSelectionFlowHandlers', () => {
  it('resolves read-only menu actions immediately', () => {
    const h = harness();
    h.run((handlers) => handlers.onMenuPick('status'));
    h.run((handlers) => handlers.onMenuPick('logs'));
    h.run((handlers) => handlers.onMenuPick('doctor'));
    h.run((handlers) => handlers.onMenuPick('prune'));
    assert.deepEqual(
      h.resolved.map((r) => r.kind),
      ['status', 'logs', 'doctor', 'prune'],
    );
  });

  it('routes build through sourceRef, or env under local override', () => {
    const remote = harness();
    remote.run((handlers) => handlers.onMenuPick('build'));
    assert.equal(remote.flow.next, 'build');
    assert.deepEqual(remote.dispatches.at(-1), { kind: 'push', screen: { kind: 'sourceRef', next: 'build' } });

    const local = harness({}, true);
    local.run((handlers) => handlers.onMenuPick('build'));
    assert.deepEqual(local.flow, {
      next: 'build',
      sourceRef: { kind: 'local', path: '/tmp/unitsync-local' },
    });
    assert.deepEqual(local.dispatches.at(-1), { kind: 'push', screen: { kind: 'env' } });
  });

  it('routes deploy and migrate through sourceRef, then env under local override', () => {
    const remote = harness();
    remote.run((handlers) => handlers.onMenuPick('deploy'));
    assert.equal(remote.flow.next, 'deploy');
    assert.deepEqual(remote.dispatches.at(-1), { kind: 'push', screen: { kind: 'sourceRef', next: 'deploy' } });

    const local = harness({}, true);
    local.run((handlers) => handlers.onMenuPick('migrate'));
    assert.equal(local.flow.next, 'migrate');
    assert.deepEqual(local.dispatches.at(-1), { kind: 'push', screen: { kind: 'env' } });
  });

  it('opens artifact app picker for deploy-from-artifact and frontend rollback', () => {
    const deploy = harness();
    deploy.run((handlers) => handlers.onMenuPick('deployArtifact'));
    assert.equal(deploy.flow.next, 'deployArtifact');
    assert.deepEqual(deploy.dispatches.at(-1), { kind: 'push', screen: { kind: 'artifactApp' } });

    const rollback = harness();
    rollback.run((handlers) => handlers.onRollbackKindPick('frontend'));
    assert.equal(rollback.flow.next, 'rollbackFrontend');
    assert.deepEqual(rollback.dispatches.at(-1), { kind: 'push', screen: { kind: 'artifactApp' } });
  });

  it('resolves backend rollback immediately and artifact flows once app+env are chosen', () => {
    const backend = harness();
    backend.run((handlers) => handlers.onRollbackKindPick('backend'));
    assert.deepEqual(backend.resolved, [{ kind: 'rollback' }]);

    const artifact = harness({ next: 'deployArtifact', artifactApp: 'cac' });
    artifact.run((handlers) => handlers.onEnvPick('staging'));
    assert.deepEqual(artifact.resolved, [
      { kind: 'deployArtifact', app: 'cac', envKey: 'staging' },
    ]);
  });

  it('propagates env → buildTargets / deployPlan / confirm, then confirms plans', () => {
    const build = harness({
      next: 'build',
      sourceRef: { kind: 'local', path: '/tmp/unitsync-local' },
    });
    build.run((handlers) => handlers.onEnvPick('staging'));
    assert.equal(build.flow.envKey, 'staging');
    assert.deepEqual(build.dispatches.at(-1), { kind: 'push', screen: { kind: 'buildTargets' } });
    build.run((handlers) => handlers.onBuildTargetsPick(['backend']));
    assert.deepEqual(build.resolved, [
      {
        kind: 'build',
        sourceRef: { kind: 'local', path: '/tmp/unitsync-local' },
        targets: ['backend'],
        envKey: 'staging',
      },
    ]);

    const deploy = harness({
      next: 'deploy',
      sourceRef: { kind: 'develop', sha: 'abc1234deadbeef', label: 'develop (tip)' },
    });
    deploy.run((handlers) => handlers.onEnvPick('staging'));
    assert.deepEqual(deploy.dispatches.at(-1), { kind: 'push', screen: { kind: 'deployPlan' } });
    const plan = { deployBackend: true, runMigrate: true, frontends: ['cac' as const] };
    deploy.run((handlers) => handlers.onDeployPlanPick(plan));
    assert.deepEqual(deploy.flow.plan, plan);
    deploy.run((handlers) => handlers.onConfirm());
    assert.deepEqual(deploy.resolved, [
      {
        kind: 'deploy',
        sourceRef: { kind: 'develop', sha: 'abc1234deadbeef', label: 'develop (tip)' },
        plan,
      },
    ]);

    const migrate = harness({
      next: 'migrate',
      sourceRef: { kind: 'develop', sha: 'abc1234deadbeef', label: 'develop (tip)' },
    });
    migrate.run((handlers) => handlers.onEnvPick('staging'));
    assert.deepEqual(migrate.dispatches.at(-1), { kind: 'push', screen: { kind: 'confirm' } });
    migrate.run((handlers) => handlers.onConfirm());
    assert.deepEqual(migrate.resolved, [
      {
        kind: 'migrate',
        sourceRef: { kind: 'develop', sha: 'abc1234deadbeef', label: 'develop (tip)' },
        plan: { deployBackend: false, runMigrate: true, frontends: [] },
      },
    ]);
  });

  it('pushes custom-text input from source-ref picker', () => {
    const h = harness();
    h.run((handlers) => handlers.onSourceRefPick({ kind: 'custom' }));
    assert.deepEqual(h.dispatches.at(-1), {
      kind: 'push',
      screen: { kind: 'textInput', prompt: 'Enter a tag, branch, or commit sha:' },
    });
  });
});

describe('seedForEmptyArtifact', () => {
  it('seeds the empty-artifact screen when an app has no artifacts', () => {
    assert.equal(seedForEmptyArtifact(undefined, 'staging'), undefined);
    assert.deepEqual(seedForEmptyArtifact('platform', 'staging'), {
      screen: { kind: 'emptyArtifact' },
      flow: { artifactApp: 'platform', envKey: 'staging' },
    });
  });
});

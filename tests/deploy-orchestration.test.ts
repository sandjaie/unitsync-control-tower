import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  frontendsSafeToRun,
  requiredBuildTargets,
  auditActionFor,
  assertInlineDeployDigestProvenance,
  makeRunDeploy,
  type DeployPlan,
  type DeployOrchestrationDeps,
} from '../backend/src/commands/deploy-orchestration.js';
import type { BuildResult } from '../backend/src/commands/build.js';
import { silentReporter } from '../backend/src/reporter.js';
import { testEnv } from './fixtures.js';

// These pure decision functions are the part of the deploy orchestration that
// BOTH command mode (index.ts) and interactive mode (Shell.tsx) share. They were
// previously duplicated/inlined in both entry points (and had already drifted).
// Now they live once here and are unit-tested — so the gate logic can't silently
// diverge between the two paths.

const plan = (over: Partial<DeployPlan>): DeployPlan => ({
  deployBackend: false,
  runMigrate: false,
  frontends: [],
  ...over,
});

describe('frontendsSafeToRun', () => {
  it('a frontends-only run is always safe regardless of backendOk', () => {
    assert.equal(frontendsSafeToRun(plan({ frontends: ['cac'] }), true), true);
    assert.equal(frontendsSafeToRun(plan({ frontends: ['cac'] }), false), true);
  });

  it('when a backend deploy was ticked, frontends only run if the backend succeeded', () => {
    assert.equal(frontendsSafeToRun(plan({ deployBackend: true, frontends: ['cac'] }), true), true);
    assert.equal(frontendsSafeToRun(plan({ deployBackend: true, frontends: ['cac'] }), false), false);
  });

  it('when a migration was ticked, frontends only run if it succeeded (not detached/failed)', () => {
    assert.equal(frontendsSafeToRun(plan({ runMigrate: true, frontends: ['platform'] }), true), true);
    assert.equal(frontendsSafeToRun(plan({ runMigrate: true, frontends: ['platform'] }), false), false);
  });
});

describe('requiredBuildTargets', () => {
  it('builds backend for a backend deploy', () => {
    assert.deepEqual(requiredBuildTargets(plan({ deployBackend: true })), ['backend']);
  });
  it('builds flyway for a migrate', () => {
    assert.deepEqual(requiredBuildTargets(plan({ runMigrate: true })), ['flyway']);
  });
  it('builds both for a backend+migrate run, backend first', () => {
    assert.deepEqual(requiredBuildTargets(plan({ deployBackend: true, runMigrate: true })), ['backend', 'flyway']);
  });
  it('builds nothing for a frontends-only run', () => {
    assert.deepEqual(requiredBuildTargets(plan({ frontends: ['cac'] })), []);
  });
});

describe('auditActionFor', () => {
  it("is 'deploy' when a backend rolls, 'migrate' otherwise", () => {
    assert.equal(auditActionFor(plan({ deployBackend: true })), 'deploy');
    assert.equal(auditActionFor(plan({ deployBackend: true, runMigrate: true })), 'deploy');
    assert.equal(auditActionFor(plan({ runMigrate: true })), 'migrate');
  });
});

describe('assertInlineDeployDigestProvenance', () => {
  const built = (digestSource: 'buildx' | 'ecr-tag'): BuildResult => ({
    images: [{
      target: 'backend',
      tag: '1.0.0-develop.gabcdef0',
      digest: `sha256:${'a'.repeat(64)}`,
      digestSource,
      ref: `registry/backend@sha256:${'a'.repeat(64)}`,
    }],
    frontends: [],
  });

  it('accepts only digests captured from the inline buildx run', () => {
    assert.doesNotThrow(() => assertInlineDeployDigestProvenance(built('buildx')));
    assert.throws(
      () => assertInlineDeployDigestProvenance(built('ecr-tag')),
      /Refusing inline deploy.*Deploy catalog/,
    );
  });
});

describe('makeRunDeploy digest provenance boundary', () => {
  const env = testEnv();
  const sourceRef = { kind: 'develop', sha: 'abcdef0', label: 'develop' } as const;
  const deployPlan = plan({ deployBackend: true });
  const built = (digestSource: 'buildx' | 'ecr-tag'): BuildResult => ({
    images: [{
      target: 'backend',
      tag: '1.0.0-develop.gabcdef0',
      digest: `sha256:${'a'.repeat(64)}`,
      digestSource,
      ref: `registry/backend@sha256:${'a'.repeat(64)}`,
    }],
    frontends: [],
  });

  function deps(result: BuildResult, deployCalls: number[]): DeployOrchestrationDeps {
    return {
      buildTargetsForSelection: () => Promise.resolve(result),
      runDeployWithBuiltImages: () => {
        deployCalls.push(1);
        return Promise.resolve({ ok: true });
      },
    };
  }

  it('rejects a reused digest before the deploy boundary', async () => {
    const deployCalls: number[] = [];
    const run = makeRunDeploy({} as never, env, deployPlan, sourceRef, 10, {}, deps(built('ecr-tag'), deployCalls));

    await assert.rejects(() => run(silentReporter()), /Refusing inline deploy/);
    assert.deepEqual(deployCalls, []);
  });

  it('passes a digest from this buildx run to the deploy boundary', async () => {
    const deployCalls: number[] = [];
    const run = makeRunDeploy({} as never, env, deployPlan, sourceRef, 10, {}, deps(built('buildx'), deployCalls));

    assert.deepEqual(await run(silentReporter()), { ok: true });
    assert.deepEqual(deployCalls, [1]);
  });
});

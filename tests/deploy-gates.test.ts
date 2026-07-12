import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deployBackend, migrateOnly, type DeployDeps } from '../backend/src/commands/deploy.js';
import type { smoke } from '../backend/src/aws/health.js';
import { captureReporter, type DeployEvent } from '../cli/src/ui/deploy-view/reporter.js';
import { testEnv, fakeClients, muteStdoutForFile } from './fixtures.js';

muteStdoutForFile(); // clack spinner ANSI vs runner IPC (UCT-12)

const env = testEnv();
const DIGEST = `sha256:${'a'.repeat(64)}`;
const BACKEND_IMG = `registry/backend-repo@${DIGEST}`;
const FLYWAY_IMG = `registry/migrate-repo@${DIGEST}`;
const NEW = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family:42';
const OLD = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family:41';

const smokeGreen: typeof smoke = () =>
  Promise.resolve({
    ok: true,
    results: [
      { path: 'healthz', url: 'u', status: 200, ok: true },
      { path: 'readyz', url: 'u', status: 200, ok: true },
    ],
  });
const smokeRed: typeof smoke = () =>
  Promise.resolve({
    ok: false,
    results: [
      { path: 'healthz', url: 'u', status: 200, ok: true },
      { path: 'readyz', url: 'u', status: 503, ok: false },
    ],
  });

const fastWait: DeployDeps['rollWait'] = { intervalMs: 1, maxWaitSeconds: 5 };

function liveOn(taskDef: string) {
  // Shaped like a real settled DescribeServices response: one COMPLETED
  // PRIMARY deployment (the in-flight guard reads deployments too).
  return {
    services: [
      {
        taskDefinition: taskDef,
        desiredCount: 2,
        runningCount: 2,
        pendingCount: 0,
        deployments: [
          {
            status: 'PRIMARY',
            rolloutState: 'COMPLETED',
            taskDefinition: taskDef,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
          },
        ],
      },
    ],
  };
}

function settled(taskDef: string) {
  return {
    services: [
      {
        taskDefinition: taskDef,
        desiredCount: 2,
        runningCount: 2,
        pendingCount: 0,
        deployments: [
          {
            status: 'PRIMARY',
            rolloutState: 'COMPLETED',
            taskDefinition: taskDef,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
          },
        ],
      },
    ],
  };
}

function rollingBoth(taskDef: string, other: string) {
  return {
    services: [
      {
        taskDefinition: taskDef,
        desiredCount: 2,
        runningCount: 1,
        pendingCount: 1,
        deployments: [
          {
            status: 'PRIMARY',
            rolloutState: 'IN_PROGRESS',
            taskDefinition: taskDef,
            desiredCount: 2,
            runningCount: 1,
            pendingCount: 1,
          },
          {
            status: 'ACTIVE',
            rolloutState: 'COMPLETED',
            taskDefinition: other,
            desiredCount: 2,
            runningCount: 1,
            pendingCount: 0,
          },
        ],
      },
    ],
  };
}

function registerHandlers(newArn: string) {
  return {
    GetParametersCommand: { Parameters: [{ Name: env.parameters.whatsappPublicPhoneE164 }] },
    DescribeSecretCommand: {},
    RegisterTaskDefinitionCommand: { taskDefinition: { taskDefinitionArn: newArn } },
  };
}

const quietLogs = { FilterLogEventsCommand: { events: [] } };

describe('deployBackend gate table', () => {
  it('rejects non-digest image refs before touching AWS', async () => {
    const { clients, calls } = fakeClients({});
    await assert.rejects(
      deployBackend(clients, env, {
        runMigrate: false,
        backendImage: 'registry/backend-repo:latest',
        migrateImage: FLYWAY_IMG,
      }),
      /not a digest ref/,
    );
    assert.equal(calls.length, 0);
  });

  it('refuses to start while another rollout is in flight (UCT-11)', async () => {
    const { clients, calls } = fakeClients({
      // First snapshot: two deployments — a rollout is converging.
      DescribeServicesCommand: rollingBoth(NEW, OLD),
    });
    await assert.rejects(
      deployBackend(clients, env, {
        runMigrate: true,
        backendImage: BACKEND_IMG,
        migrateImage: FLYWAY_IMG,
      }),
      /already in flight/,
    );
    // Nothing was registered, run, or rolled.
    for (const forbidden of ['RegisterTaskDefinitionCommand', 'RunTaskCommand', 'UpdateServiceCommand']) {
      assert.equal(calls.some((c) => c.name === forbidden), false, forbidden);
    }
  });

  it('fails secret preflight before migrate, register, or UpdateService', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: liveOn(OLD),
      GetParametersCommand: { InvalidParameters: [env.parameters.whatsappPublicPhoneE164] },
      DescribeSecretCommand: {},
    });
    const result = await deployBackend(clients, env, {
      runMigrate: true,
      backendImage: BACKEND_IMG,
      migrateImage: FLYWAY_IMG,
    });
    assert.deepEqual(result, {
      ok: false,
      failedStage: 'secret-preflight',
      preDeployLive: OLD,
    });
    for (const forbidden of ['RegisterTaskDefinitionCommand', 'RunTaskCommand', 'UpdateServiceCommand']) {
      assert.equal(calls.some((call) => call.name === forbidden), false, forbidden);
    }
  });

  it('aborts the rollout when the migration gate fails', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: liveOn(OLD),
      ...registerHandlers(NEW),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: {
        tasks: [
          { lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 1 }] },
        ],
      },
    });
    const result = await deployBackend(clients, env, {
      runMigrate: true,
      backendImage: BACKEND_IMG,
      migrateImage: FLYWAY_IMG,
    });
    assert.deepEqual(result, { ok: false, failedStage: 'migrate', preDeployLive: OLD });
    // The backend service must never have been rolled.
    assert.equal(calls.some((c) => c.name === 'UpdateServiceCommand'), false);
  });

  it('reports an UpdateService failure as its own stage, not a breaker rollback', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: liveOn(OLD),
      ...registerHandlers(NEW),
      UpdateServiceCommand: () => {
        throw new Error('AccessDeniedException: not authorized');
      },
    });
    const result = await deployBackend(clients, env, {
      runMigrate: false,
      backendImage: BACKEND_IMG,
      migrateImage: FLYWAY_IMG,
    });
    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'roll');
    assert.equal(result.rolledBackTo, undefined);
    assert.equal(result.preDeployLive, OLD);
  });

  it('detects a circuit-breaker rollback when the service settles elsewhere', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        liveOn(OLD), // in-flight guard + pre-deploy capture (one snapshot)
        rollingBoth(NEW, OLD), // watcher sees the new deployment...
        settled(OLD), // ...then the breaker reverts to OLD
        liveOn(OLD), // post-roll live check
      ],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'circuit-breaker-rollback');
    assert.equal(result.rolledBackTo, OLD);
    assert.equal(result.preDeployLive, OLD);
  });

  it('fails as rollout-timeout instead of smoke-greening an unconverged service', async () => {
    const { clients, calls } = fakeClients({
      // The service NEVER settles: the desired task-def is NEW (UpdateService
      // took effect) but old tasks are still serving.
      DescribeServicesCommand: [liveOn(OLD), rollingBoth(NEW, OLD)],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: { intervalMs: 1, maxWaitSeconds: 0 }, smokeFn: smokeGreen },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'rollout-timeout');
    assert.equal(result.preDeployLive, OLD);
    // Neither the smoke probe nor pruning may have run.
    assert.equal(calls.some((c) => c.name === 'ListTaskDefinitionsCommand'), false);
  });

  it('fails closed as post-roll-verify when the verification read itself fails', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: [
        liveOn(OLD), // in-flight guard + pre-deploy capture (one snapshot)
        settled(NEW), // rollout converges
        () => {
          throw new Error('DescribeServices throttled');
        }, // post-roll live read fails
      ],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeGreen },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'post-roll-verify');
    assert.equal(result.deployedTaskDef, NEW);
    assert.equal(result.preDeployLive, OLD);
    // No smoke, no prune, no further mutation after the failed verification.
    assert.equal(calls.some((c) => c.name === 'ListTaskDefinitionsCommand'), false);
    assert.equal(calls.filter((c) => c.name === 'UpdateServiceCommand').length, 1);
  });

  it('fails as rollout-timeout when the settled-state check itself throws', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        liveOn(OLD), // in-flight guard + pre-deploy capture (one snapshot)
        rollingBoth(NEW, OLD), // watcher: never converges (maxWaitSeconds 0)
        liveOn(NEW), // stage-4 live read succeeds
        () => {
          throw new Error('DescribeServices throttled');
        }, // rolloutSettledOn read fails → must fail CLOSED
      ],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: { intervalMs: 1, maxWaitSeconds: 0 }, smokeFn: smokeGreen },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'rollout-timeout');
    assert.equal(result.preDeployLive, OLD);
  });

  it('reverts to the CAPTURED pre-deploy revision on smoke failure and verifies it', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: [
        liveOn(OLD), // in-flight guard + pre-deploy capture (one snapshot)
        settled(NEW), // rollout converges
        liveOn(NEW), // post-roll live check
        settled(OLD), // revert watcher
        liveOn(OLD), // revert verification
      ],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeRed },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'smoke');
    assert.equal(result.rolledBackTo, OLD);
    assert.equal(result.preDeployLive, OLD);
    // Exactly two rolls: the deploy and the revert — and the revert targeted OLD.
    const rolls = calls.filter((c) => c.name === 'UpdateServiceCommand');
    assert.equal(rolls.length, 2);
    assert.equal((rolls[1]?.input as { taskDefinition?: string }).taskDefinition, OLD);
  });

  it('does not report an unverified smoke-failure revert as completed', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        liveOn(OLD),
        settled(NEW),
        liveOn(NEW),
        () => { throw new Error('revert verification failed'); },
      ],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeRed },
    );

    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'smoke');
    assert.equal(result.rolledBackTo, undefined);
    assert.equal(result.preDeployLive, OLD);
  });

  it('does not attempt a revert when there is no distinct prior revision', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: [liveOn(OLD), settled(OLD), liveOn(OLD)],
      ...registerHandlers(OLD), // register returns the SAME revision that is live
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeRed },
    );
    assert.equal(result.ok, false);
    assert.equal(result.failedStage, 'smoke');
    assert.equal(result.rolledBackTo, undefined);
    assert.equal(result.preDeployLive, OLD);
    assert.equal(calls.filter((c) => c.name === 'UpdateServiceCommand').length, 1);
  });

  it('succeeds end-to-end and prunes only after smoke green', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: [liveOn(OLD), settled(NEW), liveOn(NEW)],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ListTaskDefinitionsCommand: { taskDefinitionArns: [NEW, OLD] },
      ...quietLogs,
    });
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG, pruneKeep: 2 },
      { rollWait: fastWait, smokeFn: smokeGreen },
    );
    assert.deepEqual(result, { ok: true, deployedTaskDef: NEW, preDeployLive: OLD });
    assert.equal(calls.some((c) => c.name === 'ListTaskDefinitionsCommand'), true);
  });

  it('emits the stage event sequence a reporter/UI can render (happy path)', async () => {
    // Same settled+green fixture the success test uses, plus a passing migrate
    // gate (exit 0) so the migrate stage is exercised end-to-end.
    const { clients } = fakeClients({
      DescribeServicesCommand: [liveOn(OLD), settled(NEW), liveOn(NEW)],
      ...registerHandlers(NEW),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 0 }] }],
      },
      UpdateServiceCommand: {},
      ListTaskDefinitionsCommand: { taskDefinitionArns: [NEW, OLD] },
      ...quietLogs,
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: true, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeGreen, reporter },
    );
    assert.equal(result.ok, true);
    const seq = events
      .filter((e): e is Extract<DeployEvent, { t: 'start' | 'done' }> =>
        e.t === 'start' || e.t === 'done',
      )
      .map((e) => `${e.t}:${e.stage}`);
    // secret-preflight → migrate → register → roll → verify → smoke → prune, each started then
    // done, in order (this fixture prunes after a green smoke, so the prune
    // stage is exercised too).
    assert.deepEqual(seq, [
      'start:secret-preflight', 'done:secret-preflight',
      'start:migrate', 'done:migrate',
      'start:register', 'done:register',
      'start:roll', 'done:roll',
      'start:verify', 'done:verify',
      'start:smoke', 'done:smoke',
      'start:prune', 'done:prune',
    ]);
  });

  it('emits stageFailed on the failing stage and a migration-safety note (breaker rollback after migrate)', async () => {
    // Same breaker-rollback fixture the detection test uses, plus a passing
    // migrate gate so a migration is applied before the breaker rolls back —
    // the forward-only Migration Safety notice must be emitted.
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        liveOn(OLD), // in-flight guard + pre-deploy capture (one snapshot)
        rollingBoth(NEW, OLD), // watcher sees the new deployment...
        settled(OLD), // ...then the breaker reverts to OLD
        liveOn(OLD), // post-roll live check
      ],
      ...registerHandlers(NEW),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 0 }] }],
      },
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients,
      env,
      { runMigrate: true, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeGreen, reporter },
    );
    assert.equal(result.failedStage, 'circuit-breaker-rollback');
    assert.ok(events.some((e) => e.t === 'failed' && e.stage === 'verify'));
    assert.ok(events.some((e) => e.t === 'note' && e.kind === 'migration-safety'));
  });
});

describe('deployBackend failure-stage -> view-stage mapping (event level)', () => {
  // The reducer's `failed` branch is stage-AGNOSTIC — the ONLY place a
  // mis-mapping (wrong view stage), a DROPPED stageFailed (panel never turns
  // red), or a lost migration-safety note can be caught is here, at the
  // deploy.ts -> DeployEvent boundary. Each case pins: the exact view stage
  // that turns red, that DeployResult.failedStage is unchanged, and whether the
  // forward-only migration-safety note fires (only on migrationApplied paths).
  const failedStages = (events: DeployEvent[]): string[] =>
    events.filter((e): e is Extract<DeployEvent, { t: 'failed' }> => e.t === 'failed').map((e) => e.stage);
  const hasSafetyNote = (events: DeployEvent[]): boolean =>
    events.some((e) => e.t === 'note' && e.kind === 'migration-safety');

  it('migrate gate failure -> stageFailed(migrate); no safety note (migration never applied)', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: liveOn(OLD),
      ...registerHandlers(NEW),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 1 }] }],
      },
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients, env,
      { runMigrate: true, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { reporter },
    );
    assert.equal(result.failedStage, 'migrate');
    assert.deepEqual(failedStages(events), ['migrate']);
    assert.equal(hasSafetyNote(events), false); // gate failed BEFORE the DB changed
  });

  it('register failure -> stageFailed(register); after a migration, the safety note fires', async () => {
    // runMigrate:true registers TWICE — flyway (migrate gate) first, backend
    // second. Let the flyway register succeed and the BACKEND register throw,
    // so the failure lands on the register stage AFTER the DB was migrated.
    const { clients } = fakeClients({
      DescribeServicesCommand: liveOn(OLD),
      GetParametersCommand: { Parameters: [{ Name: env.parameters.whatsappPublicPhoneE164 }] },
      DescribeSecretCommand: {},
      RegisterTaskDefinitionCommand: [
        { taskDefinition: { taskDefinitionArn: 'arn:aws:ecs:ap-south-1:1:task-definition/flyway-family:9' } },
        () => {
          throw new Error('AccessDeniedException: RegisterTaskDefinition');
        },
      ],
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 0 }] }],
      },
    });
    const { reporter, events } = captureReporter();
    await assert.rejects(
      deployBackend(
        clients, env,
        { runMigrate: true, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
        { reporter },
      ),
      /RegisterTaskDefinition/,
    );
    assert.deepEqual(failedStages(events), ['register']);
    assert.equal(hasSafetyNote(events), true); // migration already applied -> forward-only notice
  });

  it('UpdateService failure -> stageFailed(roll), never a breaker rollback', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: liveOn(OLD),
      ...registerHandlers(NEW),
      UpdateServiceCommand: () => {
        throw new Error('AccessDeniedException: not authorized');
      },
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients, env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { reporter },
    );
    assert.equal(result.failedStage, 'roll');
    assert.deepEqual(failedStages(events), ['roll']);
    assert.equal(hasSafetyNote(events), false);
  });

  it('post-roll-verify read failure -> stageFailed(verify)', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        liveOn(OLD),
        settled(NEW),
        () => {
          throw new Error('DescribeServices throttled');
        },
      ],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients, env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeGreen, reporter },
    );
    assert.equal(result.failedStage, 'post-roll-verify');
    assert.deepEqual(failedStages(events), ['verify']);
  });

  it('rollout-timeout -> stageFailed(verify) (the arbiter is a verify-stage failure in the view)', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [liveOn(OLD), rollingBoth(NEW, OLD)],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients, env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: { intervalMs: 1, maxWaitSeconds: 0 }, smokeFn: smokeGreen, reporter },
    );
    assert.equal(result.failedStage, 'rollout-timeout');
    assert.deepEqual(failedStages(events), ['verify']);
  });

  it('smoke failure with a distinct prior revision -> stageFailed(smoke) + reverts', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [liveOn(OLD), settled(NEW), liveOn(NEW), settled(OLD), liveOn(OLD)],
      ...registerHandlers(NEW),
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients, env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeRed, reporter },
    );
    assert.equal(result.failedStage, 'smoke');
    // Every stageFailed on this path must be on the smoke stage (the revert
    // reporting also lives on smoke) — never a stray verify/roll red row.
    assert.deepEqual([...new Set(failedStages(events))], ['smoke']);
  });

  it('smoke failure with no distinct prior revision -> stageFailed(smoke)', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [liveOn(OLD), settled(OLD), liveOn(OLD)],
      ...registerHandlers(OLD), // register returns the SAME revision that is live
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients, env,
      { runMigrate: false, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeRed, reporter },
    );
    assert.equal(result.failedStage, 'smoke');
    assert.deepEqual(failedStages(events), ['smoke']);
  });

  it('circuit-breaker rollback AFTER a migration -> stageFailed(verify) + safety note', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [liveOn(OLD), rollingBoth(NEW, OLD), settled(OLD), liveOn(OLD)],
      ...registerHandlers(NEW),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 0 }] }],
      },
      UpdateServiceCommand: {},
      ...quietLogs,
    });
    const { reporter, events } = captureReporter();
    const result = await deployBackend(
      clients, env,
      { runMigrate: true, backendImage: BACKEND_IMG, migrateImage: FLYWAY_IMG },
      { rollWait: fastWait, smokeFn: smokeGreen, reporter },
    );
    assert.equal(result.failedStage, 'circuit-breaker-rollback');
    assert.deepEqual(failedStages(events), ['verify']);
    assert.equal(hasSafetyNote(events), true);
  });
});

describe('migrateOnly', () => {
  it('rejects non-digest refs', async () => {
    const { clients } = fakeClients({});
    await assert.rejects(migrateOnly(clients, env, 'repo:latest'), /not a digest ref/);
  });

  it('returns the clean migrate failure without pruning', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: liveOn(OLD),
      ...registerHandlers(NEW),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate' }] }],
      },
    });
    const result = await migrateOnly(clients, env, FLYWAY_IMG);
    assert.deepEqual(result, { ok: false, failedStage: 'migrate' });
    assert.equal(calls.some((c) => c.name === 'ListTaskDefinitionsCommand'), false);
  });
});

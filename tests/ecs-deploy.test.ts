import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  runFlywayMigrate,
  previousBackendRevision,
  waitServiceStable,
  rolloutSettledOn,
  registerRevisionWithImage,
  pruneDeployTaskDefinitions,
  assertNoRolloutInFlight,
  activeBackendRevisions,
  deregisterTaskDefinitions,
} from '../src/aws/ecs.js';
import { testEnv, fakeClients } from './fixtures.js';

const env = testEnv();
const FLYWAY_ARN = 'arn:aws:ecs:ap-south-1:1:task-definition/flyway-family:9';
const NEW = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family:42';
const OLD = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family:41';

function flywayRegisterHandlers() {
  return {
    DescribeTaskDefinitionCommand: {
      taskDefinition: {
        family: 'flyway-family',
        containerDefinitions: [{ name: 'flyway-migrate', image: 'old-image' }],
      },
    },
    RegisterTaskDefinitionCommand: { taskDefinition: { taskDefinitionArn: FLYWAY_ARN } },
  };
}

function stoppedTask(exitCode: number | undefined, stoppedReason?: string) {
  return {
    tasks: [
      {
        lastStatus: 'STOPPED',
        ...(stoppedReason !== undefined ? { stoppedReason } : {}),
        containers: [
          { name: 'flyway-migrate', ...(exitCode !== undefined ? { exitCode } : {}) },
        ],
      },
    ],
  };
}

describe('runFlywayMigrate (the hard migration gate)', () => {
  it('passes only on container exit code 0', async () => {
    const { clients } = fakeClients({
      ...flywayRegisterHandlers(),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: stoppedTask(0),
    });
    const result = await runFlywayMigrate(clients, env, 'img@sha256:x');
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
  });

  it('fails the gate on a non-zero exit code', async () => {
    const { clients } = fakeClients({
      ...flywayRegisterHandlers(),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: stoppedTask(1, 'Essential container exited'),
    });
    const result = await runFlywayMigrate(clients, env, 'img@sha256:x');
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
  });

  it('treats a null/absent exit code (never ran) as a FAILURE, not a pass', async () => {
    const { clients } = fakeClients({
      ...flywayRegisterHandlers(),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: stoppedTask(undefined, 'CannotPullContainerError'),
    });
    const result = await runFlywayMigrate(clients, env, 'img@sha256:x');
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, null);
  });

  it('returns a clean gate failure (not a throw) when the wait times out', async () => {
    const { clients } = fakeClients({
      ...flywayRegisterHandlers(),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      // Task never stops — the waiter must hit maxWaitTime and be caught.
      DescribeTasksCommand: { tasks: [{ lastStatus: 'RUNNING' }] },
    });
    const result = await runFlywayMigrate(clients, env, 'img@sha256:x', {
      maxWaitSeconds: 2,
      minDelaySeconds: 1,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, null);
    assert.match(result.stoppedReason ?? '', /timed out or failed/);
  });

  it('throws when RunTask starts no task', async () => {
    const { clients } = fakeClients({
      ...flywayRegisterHandlers(),
      RunTaskCommand: { tasks: [], failures: [{ reason: 'RESOURCE:MEMORY' }] },
    });
    await assert.rejects(
      runFlywayMigrate(clients, env, 'img@sha256:x'),
      /did not start: RESOURCE:MEMORY/,
    );
  });
});

describe('previousBackendRevision (manual rollback target)', () => {
  const SIBLING = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family-canary:9';
  const R10 = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family:10';

  it('filters prefix-bleed siblings and returns the NEXT-OLDER revision', async () => {
    const { clients } = fakeClients({
      ListTaskDefinitionsCommand: { taskDefinitionArns: [NEW, SIBLING, OLD, R10] },
    });
    assert.equal(await previousBackendRevision(clients, env, NEW), OLD);
  });

  it('does not return a NEWER revision when afterArn is not the newest', async () => {
    const { clients } = fakeClients({
      ListTaskDefinitionsCommand: { taskDefinitionArns: [NEW, OLD, R10] },
    });
    assert.equal(await previousBackendRevision(clients, env, OLD), R10);
  });

  it('returns null when afterArn is missing or the oldest', async () => {
    const { clients } = fakeClients({
      ListTaskDefinitionsCommand: { taskDefinitionArns: [NEW, OLD] },
    });
    assert.equal(await previousBackendRevision(clients, env, OLD), null);
    assert.equal(await previousBackendRevision(clients, env, 'arn:missing'), null);
  });

  it('paginates past the first page', async () => {
    const { clients } = fakeClients({
      ListTaskDefinitionsCommand: [
        { taskDefinitionArns: [NEW], nextToken: 'page-2' },
        { taskDefinitionArns: [OLD] },
      ],
    });
    assert.equal(await previousBackendRevision(clients, env, NEW), OLD);
  });
});

function rolling(taskDef: string, deployments: Array<{ td: string; state?: string }>) {
  return {
    services: [
      {
        taskDefinition: taskDef,
        desiredCount: 2,
        runningCount: 1,
        pendingCount: 1,
        deployments: deployments.map((d, i) => ({
          status: i === 0 ? 'PRIMARY' : 'ACTIVE',
          rolloutState: d.state ?? 'IN_PROGRESS',
          taskDefinition: d.td,
          desiredCount: 2,
          runningCount: 1,
          pendingCount: 1,
        })),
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

describe('waitServiceStable', () => {
  it('returns once the service converges on the expected revision', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [rolling(NEW, [{ td: NEW }, { td: OLD }]), settled(NEW)],
    });
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: NEW,
      intervalMs: 1,
    });
    assert.equal(progress.stable, true);
  });

  it('returns early when the expected deployment disappears AFTER being seen', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        rolling(NEW, [{ td: NEW }, { td: OLD }]),
        rolling(OLD, [{ td: OLD }]),
      ],
    });
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: NEW,
      intervalMs: 1,
    });
    assert.equal(progress.expectedDeploymentGone, true);
  });

  it('does NOT end the watch on a stale first poll showing the PRE-deploy service settled', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        settled(OLD), // stale snapshot: one COMPLETED PRIMARY on the old revision
        rolling(NEW, [{ td: NEW }, { td: OLD }]),
        settled(NEW),
      ],
    });
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: NEW,
      intervalMs: 1,
    });
    assert.equal(progress.stable, true);
    assert.equal(progress.serviceTaskDef, NEW);
  });

  it('does NOT trust the desired task-def while the deployment still lags on the old revision', async () => {
    // UpdateService sets service.taskDefinition immediately; `deployments` can
    // lag with a single COMPLETED PRIMARY still on the OLD revision. That
    // snapshot is "stable" and the desired field matches the expectation —
    // but nothing new is serving yet, so the watch must continue.
    const desiredNewDeploymentOld = {
      services: [
        {
          taskDefinition: NEW, // desired already updated
          desiredCount: 2,
          runningCount: 2,
          pendingCount: 0,
          deployments: [
            {
              status: 'PRIMARY',
              rolloutState: 'COMPLETED',
              taskDefinition: OLD, // ...but the deployment is still the old one
              desiredCount: 2,
              runningCount: 2,
              pendingCount: 0,
            },
          ],
        },
      ],
    };
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        desiredNewDeploymentOld,
        rolling(NEW, [{ td: NEW }, { td: OLD }]),
        settled(NEW),
      ],
    });
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: NEW,
      intervalMs: 1,
    });
    assert.equal(progress.stable, true);
    assert.equal(progress.deployments[0]?.taskDef, NEW);
  });

  it('does NOT treat a lagging first poll (expected not yet visible) as gone', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [
        rolling(OLD, [{ td: OLD }]), // UpdateService not yet reflected
        rolling(NEW, [{ td: NEW }, { td: OLD }]),
        settled(NEW),
      ],
    });
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: NEW,
      intervalMs: 1,
    });
    assert.equal(progress.stable, true);
    assert.equal(progress.expectedDeploymentGone, false);
  });

  it('throws when the service never stabilises within the window', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: rolling(NEW, [{ td: NEW }, { td: OLD }]),
    });
    await assert.rejects(
      waitServiceStable(clients, env, {
        expectedTaskDefArn: NEW,
        intervalMs: 1,
        maxWaitSeconds: 0,
      }),
      /did not stabilise/,
    );
  });

  it('never lets a throwing onProgress reporter decide the outcome', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: [rolling(NEW, [{ td: NEW }]), settled(NEW)],
    });
    const progress = await waitServiceStable(clients, env, {
      expectedTaskDefArn: NEW,
      intervalMs: 1,
      onProgress: () => {
        throw new Error('CloudWatch throttled');
      },
    });
    assert.equal(progress.stable, true);
  });
});

describe('registerRevisionWithImage', () => {
  it('swaps ONLY the target container image and registers the described shape', async () => {
    const { clients, calls } = fakeClients({
      DescribeTaskDefinitionCommand: {
        taskDefinition: {
          family: 'backend-family',
          taskRoleArn: 'arn:role/task',
          executionRoleArn: 'arn:role/exec',
          cpu: '512',
          memory: '1024',
          containerDefinitions: [
            { name: 'backend-api', image: 'old-image' },
            { name: 'sidecar', image: 'sidecar-image' },
          ],
        },
      },
      RegisterTaskDefinitionCommand: { taskDefinition: { taskDefinitionArn: NEW } },
    });
    const arn = await registerRevisionWithImage(clients, 'backend-family', 'backend-api', 'new@sha256:x');
    assert.equal(arn, NEW);

    const register = calls.find((c) => c.name === 'RegisterTaskDefinitionCommand');
    const input = register?.input as {
      containerDefinitions: Array<{ name: string; image: string }>;
      taskRoleArn: string;
      executionRoleArn: string;
    };
    assert.equal(input.containerDefinitions.find((c) => c.name === 'backend-api')?.image, 'new@sha256:x');
    assert.equal(input.containerDefinitions.find((c) => c.name === 'sidecar')?.image, 'sidecar-image');
    assert.equal(input.taskRoleArn, 'arn:role/task');
    assert.equal(input.executionRoleArn, 'arn:role/exec');
  });

  it('throws when the target container is missing', async () => {
    const { clients } = fakeClients({
      DescribeTaskDefinitionCommand: {
        taskDefinition: {
          family: 'backend-family',
          containerDefinitions: [{ name: 'other', image: 'x' }],
        },
      },
    });
    await assert.rejects(
      registerRevisionWithImage(clients, 'backend-family', 'backend-api', 'new@sha256:x'),
      /not found in task-def/,
    );
  });
});

describe('pruneDeployTaskDefinitions (live-revision protection)', () => {
  it('never deregisters the revision the service is currently on', async () => {
    const family = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family';
    const arns = [`${family}:45`, `${family}:44`, `${family}:43`, `${family}:42`, `${family}:41`];
    const liveOld = `${family}:41`; // outside the keep window (breaker rollback scenario)
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: liveOld }] },
      ListTaskDefinitionsCommand: { taskDefinitionArns: arns },
      DeregisterTaskDefinitionCommand: {},
    });

    const results = await pruneDeployTaskDefinitions(clients, env, 2);

    const deregistered = calls
      .filter((c) => c.name === 'DeregisterTaskDefinitionCommand')
      .map((c) => (c.input as { taskDefinition: string }).taskDefinition);
    assert.equal(deregistered.includes(liveOld), false);
    assert.equal(deregistered.length > 0, true); // other stale revisions still pruned
    const backend = results.find((r) => r.family === env.ecs.backendTaskFamily);
    assert.equal(backend?.kept.includes(liveOld), true);
  });
});

describe('assertNoRolloutInFlight', () => {
  it('passes on a settled service and returns its task-def from the SAME snapshot', async () => {
    const { clients } = fakeClients({ DescribeServicesCommand: settled(NEW) });
    assert.equal(await assertNoRolloutInFlight(clients, env), NEW);
  });

  it('refuses while more than one deployment exists', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: rolling(NEW, [{ td: NEW }, { td: OLD }]),
    });
    await assert.rejects(assertNoRolloutInFlight(clients, env), /already in flight/);
  });

  it('refuses while a SOLE deployment is still IN_PROGRESS (breaker-rollback tail)', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: rolling(OLD, [{ td: OLD }]), // single, IN_PROGRESS
    });
    await assert.rejects(assertNoRolloutInFlight(clients, env), /already in flight/);
  });

  it('throws when the service cannot be read', async () => {
    const { clients } = fakeClients({ DescribeServicesCommand: { services: [] } });
    await assert.rejects(assertNoRolloutInFlight(clients, env), /Could not read service/);
  });
});

describe('rolloutSettledOn', () => {
  it('is true only for a single settled PRIMARY deployment on the revision', async () => {
    const { clients } = fakeClients({ DescribeServicesCommand: settled(NEW) });
    assert.equal(await rolloutSettledOn(clients, env, NEW), true);
  });

  it('is false while other deployments are still active', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: rolling(NEW, [{ td: NEW }, { td: OLD }]),
    });
    assert.equal(await rolloutSettledOn(clients, env, NEW), false);
  });

  it('is false when settled on a DIFFERENT revision', async () => {
    const { clients } = fakeClients({ DescribeServicesCommand: settled(OLD) });
    assert.equal(await rolloutSettledOn(clients, env, NEW), false);
  });
});

describe('activeBackendRevisions (rollback picker data)', () => {
  const env = testEnv();
  const fam = env.ecs.backendTaskFamily;
  const arn = (rev: number) => `arn:aws:ecs:x:1:task-definition/${fam}:${rev}`;

  function handlers(liveRev: number) {
    return {
      // newest-first ACTIVE list
      ListTaskDefinitionsCommand: { taskDefinitionArns: [arn(43), arn(42), arn(41)] },
      // liveTaskDef reads the service's current task-def
      DescribeServicesCommand: {
        services: [{ taskDefinition: arn(liveRev), deployments: [{ status: 'PRIMARY', taskDefinition: arn(liveRev) }] }],
      },
      // per-revision DescribeTaskDefinition — return image + registeredAt keyed off the requested arn
      DescribeTaskDefinitionCommand: (input: { taskDefinition: string }) => {
        const rev = Number(input.taskDefinition.split(':').pop());
        return {
          taskDefinition: {
            registeredAt: new Date(1_700_000_000_000 + rev * 1000),
            containerDefinitions: [
              { name: env.ecs.backendContainer, image: `repo:develop-abc123${rev}-20260101000000-1-aabb` },
            ],
          },
        };
      },
    };
  }

  it('lists revisions newest-first, flags the live one, extracts sha + registeredAt', async () => {
    const { clients } = fakeClients(handlers(42));
    const rows = await activeBackendRevisions(clients, env);
    assert.deepEqual(rows.map((r) => r.revision), [43, 42, 41]);
    assert.deepEqual(rows.map((r) => r.isLive), [false, true, false]);
    assert.equal(rows[0]?.imageSha, 'abc12343'); // deployTagSha of the tag (rev 43 -> sha "abc12343")
    assert.equal(typeof rows[0]?.registeredAt, 'string');
  });

  it('degrades a row whose DescribeTaskDefinition fails (sha/age null) rather than aborting', async () => {
    const { clients } = fakeClients({
      ListTaskDefinitionsCommand: { taskDefinitionArns: [arn(43), arn(42)] },
      DescribeServicesCommand: { services: [{ taskDefinition: arn(42), deployments: [{ status: 'PRIMARY', taskDefinition: arn(42) }] }] },
      DescribeTaskDefinitionCommand: () => { throw new Error('describe boom'); },
    });
    const rows = await activeBackendRevisions(clients, env);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.imageSha, null);
    assert.equal(rows[0]?.registeredAt, null);
    assert.equal(rows[1]?.isLive, true); // liveTaskDef still worked
  });
});

describe('deregisterTaskDefinitions (explicit-ARN prune from the picker)', () => {
  const env = testEnv();
  const bfam = env.ecs.backendTaskFamily;
  const ffam = env.ecs.flywayTaskFamily;
  const barn = (rev: number) => `arn:aws:ecs:x:1:task-definition/${bfam}:${rev}`;
  const farn = (rev: number) => `arn:aws:ecs:x:1:task-definition/${ffam}:${rev}`;

  it('deregisters exactly the given ARNs, grouped per family', async () => {
    const deregistered: string[] = [];
    const { clients } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: barn(43), deployments: [{ status: 'PRIMARY', taskDefinition: barn(43) }] }] },
      DeregisterTaskDefinitionCommand: (input: { taskDefinition: string }) => {
        deregistered.push(input.taskDefinition);
        return {};
      },
    });
    const results = await deregisterTaskDefinitions(clients, env, [barn(40), barn(41), farn(9)]);
    assert.deepEqual(deregistered.sort(), [barn(40), barn(41), farn(9)].sort());
    const backend = results.find((r) => r.family === bfam);
    const flyway = results.find((r) => r.family === ffam);
    assert.deepEqual(backend?.deregistered.sort(), [barn(40), barn(41)].sort());
    assert.deepEqual(flyway?.deregistered, [farn(9)]);
  });

  it('never deregisters the live revision, even if passed', async () => {
    const deregistered: string[] = [];
    const { clients } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: barn(43), deployments: [{ status: 'PRIMARY', taskDefinition: barn(43) }] }] },
      DeregisterTaskDefinitionCommand: (input: { taskDefinition: string }) => {
        deregistered.push(input.taskDefinition);
        return {};
      },
    });
    const results = await deregisterTaskDefinitions(clients, env, [barn(43), barn(40)]); // barn(43) is live
    assert.deepEqual(deregistered, [barn(40)]); // live NOT deregistered
    const backend = results.find((r) => r.family === bfam);
    assert.deepEqual(backend?.deregistered, [barn(40)]);
  });
});

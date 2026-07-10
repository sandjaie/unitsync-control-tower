import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  runFlywayMigrate,
  runFlywayInfo,
  previousBackendRevision,
  waitServiceStable,
  rolloutSettledOn,
  backendTaskDefinition,
  flywayTaskDefinition,
  registerTaskDefinition,
  validateTaskDefinitionSecrets,
  pruneDeployTaskDefinitions,
  assertNoRolloutInFlight,
  activeBackendRevisions,
  deregisterTaskDefinitions,
} from '../backend/src/aws/ecs.js';
import { testEnv, fakeClients } from './fixtures.js';

const env = testEnv();
const FLYWAY_ARN = 'arn:aws:ecs:ap-south-1:1:task-definition/flyway-family:9';
const NEW = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family:42';
const OLD = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family:41';

function flywayRegisterHandlers() {
  return {
    DescribeSecretCommand: {},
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
    const { clients, calls } = fakeClients({
      ...flywayRegisterHandlers(),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/1' }] },
      DescribeTasksCommand: stoppedTask(0),
    });
    const result = await runFlywayMigrate(clients, env, 'img@sha256:x');
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(
      calls.slice(0, 3).map((call) => call.name),
      ['DescribeSecretCommand', 'RegisterTaskDefinitionCommand', 'RunTaskCommand'],
    );
  });

  it('preflights the Flyway secret before registration or task placement', async () => {
    const { clients, calls } = fakeClients({
      DescribeSecretCommand: () => {
        throw new Error('secret missing');
      },
    });

    await assert.rejects(
      runFlywayMigrate(clients, env, 'img@sha256:x'),
      /secret preflight failed.*secret missing/,
    );
    assert.deepEqual(
      calls.map((call) => call.name),
      ['DescribeSecretCommand'],
    );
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

  it('reuses the exact task definition registered by Flyway info', async () => {
    const { clients, calls } = fakeClients({
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/reused' }] },
      DescribeTasksCommand: stoppedTask(0),
    });
    const result = await runFlywayMigrate(clients, env, 'img@sha256:x', {
      taskDefinitionArn: FLYWAY_ARN,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(calls.map((call) => call.name), ['RunTaskCommand', 'DescribeTasksCommand', 'DescribeTasksCommand']);
    assert.equal((calls[0]?.input as { taskDefinition?: string }).taskDefinition, FLYWAY_ARN);
  });
});

describe('runFlywayInfo (authoritative pending-migration plan)', () => {
  it('runs info as a command override and returns the reusable revision', async () => {
    const { clients, calls } = fakeClients({
      ...flywayRegisterHandlers(),
      RunTaskCommand: { tasks: [{ taskArn: 'arn:task/info' }] },
      DescribeTasksCommand: stoppedTask(0),
    });
    const result = await runFlywayInfo(clients, env, 'img@sha256:x');
    assert.equal(result.ok, true);
    assert.equal(result.taskDefinitionArn, FLYWAY_ARN);
    const run = calls.find((call) => call.name === 'RunTaskCommand')?.input as {
      overrides?: { containerOverrides?: Array<{ command?: string[] }> };
      startedBy?: string;
    };
    assert.deepEqual(run.overrides?.containerOverrides?.[0]?.command?.slice(-2), ['-outputType=json', 'info']);
    assert.equal(run.startedBy, 'unitsync-deploy-info');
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

describe('UCT-owned task definitions', () => {
  it('renders the complete backend shape from committed config', () => {
    const input = backendTaskDefinition(env, 'new@sha256:x');
    const runtimeSecrets = env.secrets.runtimeKeys.map((name) => ({
      name,
      valueFrom: `${env.secrets.runtimeArn}:${name}::`,
    }));
    assert.deepEqual(input, {
      family: env.ecs.backendTaskFamily,
      taskRoleArn: env.ecs.taskRoleArn,
      executionRoleArn: env.ecs.executionRoleArn,
      networkMode: 'awsvpc',
      requiresCompatibilities: ['FARGATE'],
      cpu: env.ecs.taskCpu,
      memory: env.ecs.taskMemory,
      containerDefinitions: [
        {
          name: env.ecs.backendContainer,
          image: 'new@sha256:x',
          essential: true,
          portMappings: [
            {
              containerPort: env.ecs.containerPort,
              hostPort: env.ecs.containerPort,
              protocol: 'tcp',
            },
          ],
          secrets: [
            { name: 'DATABASE_URL', valueFrom: env.secrets.databaseUrlArn },
            ...runtimeSecrets,
            { name: 'REDIS_PASSWORD', valueFrom: env.secrets.redisAuthTokenArn },
            {
              name: 'WHATSAPP_PUBLIC_PHONE_E164',
              valueFrom: env.parameters.whatsappPublicPhoneE164,
            },
          ],
          environment: [
            { name: 'NODE_ENV', value: 'production' },
            { name: 'UNITSYNC_ENV', value: env.key },
            { name: 'BASE_DOMAIN', value: env.api.baseDomain },
            { name: 'API_PUBLIC_BASE_URL', value: `https://${env.api.baseHost}` },
            { name: 'PLATFORM_ADMIN_ORIGIN', value: `https://${env.api.platformAdminHost}` },
            { name: 'MULTI_SOCIETY_HOSTING', value: 'true' },
            { name: 'DNS_PROVISIONING_ENABLED', value: 'false' },
            { name: 'AWS_REGION', value: env.region },
            { name: 'REDIS_HOST', value: env.redis.endpoint },
            { name: 'REDIS_PORT', value: String(env.redis.port) },
            { name: 'REDIS_TLS', value: 'true' },
            { name: 'REDIS_CA_CERT_PATH', value: '' },
            { name: 'PG_CA_CERT_PATH', value: '' },
            { name: 'MEDIA_BUCKET', value: env.storage.mediaBucket },
            { name: 'BULK_UPLOAD_UPLOADS_BUCKET', value: env.storage.uploadsBucket },
            { name: 'BULK_UPLOAD_REPORTS_BUCKET', value: env.storage.reportsBucket },
          ],
          healthCheck: {
            command: [
              'CMD-SHELL',
              `wget -q -O - http://localhost:${env.ecs.containerPort}/healthz || exit 1`,
            ],
            interval: 30,
            timeout: 5,
            retries: 3,
            startPeriod: 60,
          },
          logConfiguration: {
            logDriver: 'awslogs',
            options: {
              'awslogs-group': '/ecs/test-backend',
              'awslogs-region': env.region,
              'awslogs-stream-prefix': 'backend',
            },
          },
        },
      ],
    });
  });

  it('renders Flyway without inheriting an older revision', () => {
    const input = flywayTaskDefinition(env, 'flyway@sha256:x');
    assert.deepEqual(input, {
      family: env.ecs.flywayTaskFamily,
      taskRoleArn: env.ecs.taskRoleArn,
      executionRoleArn: env.ecs.executionRoleArn,
      networkMode: 'awsvpc',
      requiresCompatibilities: ['FARGATE'],
      cpu: env.ecs.taskCpu,
      memory: env.ecs.taskMemory,
      containerDefinitions: [
        {
          name: env.ecs.flywayContainer,
          image: 'flyway@sha256:x',
          essential: true,
          command: [
            `-url=jdbc:postgresql://${env.rds.endpoint}:${env.rds.port}/${env.rds.database}?sslmode=require`,
            `-user=${env.rds.user}`,
            'migrate',
          ],
          secrets: [
            { name: 'FLYWAY_PASSWORD', valueFrom: `${env.rds.passwordSecretArn}:password::` },
          ],
          logConfiguration: {
            logDriver: 'awslogs',
            options: {
              'awslogs-group': '/ecs/test-flyway',
              'awslogs-region': env.region,
              'awslogs-stream-prefix': 'flyway',
            },
          },
        },
      ],
    });
  });

  it('validates SSM and deduplicated Secrets Manager targets before registration', async () => {
    const { clients, calls } = fakeClients({
      GetParametersCommand: { Parameters: [{ Name: env.parameters.whatsappPublicPhoneE164 }] },
      DescribeSecretCommand: {},
    });
    await validateTaskDefinitionSecrets(clients, backendTaskDefinition(env, 'new@sha256:x'));
    assert.deepEqual(
      calls
        .filter((call) => call.name === 'DescribeSecretCommand')
        .map((call) => (call.input as { SecretId: string }).SecretId)
        .sort(),
      [env.secrets.databaseUrlArn, env.secrets.redisAuthTokenArn, env.secrets.runtimeArn].sort(),
    );
    assert.deepEqual(
      calls.find((call) => call.name === 'GetParametersCommand')?.input,
      { Names: [env.parameters.whatsappPublicPhoneE164], WithDecryption: false },
    );
  });

  it('fails fast when SSM reports a missing parameter', async () => {
    const { clients } = fakeClients({
      GetParametersCommand: { InvalidParameters: [env.parameters.whatsappPublicPhoneE164] },
      DescribeSecretCommand: {},
    });
    await assert.rejects(
      validateTaskDefinitionSecrets(clients, backendTaskDefinition(env, 'new@sha256:x')),
      /WHATSAPP_PUBLIC_PHONE_E164/,
    );
  });

  it('fails fast when Secrets Manager cannot describe a target', async () => {
    const { clients } = fakeClients({
      GetParametersCommand: { Parameters: [{ Name: env.parameters.whatsappPublicPhoneE164 }] },
      DescribeSecretCommand: () => {
        throw new Error('ResourceNotFoundException');
      },
    });
    await assert.rejects(
      validateTaskDefinitionSecrets(clients, backendTaskDefinition(env, 'new@sha256:x')),
      /ResourceNotFoundException/,
    );
  });

  it('fails fast when a secret is scheduled for deletion', async () => {
    const { clients } = fakeClients({
      GetParametersCommand: { Parameters: [{ Name: env.parameters.whatsappPublicPhoneE164 }] },
      DescribeSecretCommand: { DeletedDate: new Date('2026-07-09T00:00:00Z') },
    });
    await assert.rejects(
      validateTaskDefinitionSecrets(clients, backendTaskDefinition(env, 'new@sha256:x')),
      /scheduled for deletion/,
    );
  });

  it('rejects unsupported valueFrom targets', async () => {
    const { clients } = fakeClients({});
    await assert.rejects(
      validateTaskDefinitionSecrets(clients, {
        family: 'unsupported-family',
        containerDefinitions: [{ name: 'x', secrets: [{ name: 'X', valueFrom: 'plain-text' }] }],
      }),
      /Unsupported task-definition secret valueFrom target.*plain-text/,
    );
  });

  it('registers the rendered input without describing a previous revision', async () => {
    const input = backendTaskDefinition(env, 'new@sha256:x');
    const { clients, calls } = fakeClients({
      RegisterTaskDefinitionCommand: { taskDefinition: { taskDefinitionArn: NEW } },
    });
    assert.equal(await registerTaskDefinition(clients, input), NEW);
    assert.deepEqual(calls, [{ name: 'RegisterTaskDefinitionCommand', input }]);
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

import type { AwsClients } from '../backend/src/aws/clients.js';
import type { EnvConfig } from '../backend/src/config/environments.js';

/**
 * Drop clack UI output from stdout for the whole test file (UCT-12): the
 * node test-runner's child protocol is length-prefixed binary on stdout, so
 * ANY interleaved JS-level text write can corrupt its framing ("Unable to
 * deserialize cloned data"). Policy: drop every STRING chunk (UI text) and
 * pass Buffers through (the runner's serialized protocol frames), so
 * reporting is unaffected.
 * ASSUMPTIONS (validated on node 22, per-file child isolation): protocol
 * frames arrive as Buffers, UI text as strings; --test-isolation=none would
 * leak the filter across files. Revisit on a node major upgrade.
 * A trailing write callback is still invoked for dropped chunks so callers
 * awaiting write completion never hang. Returns a restore handle; files that
 * CAPTURE stdout can also swap the writer temporarily — restoring it
 * restores the filter.
 */
export function muteStdoutForFile(): () => void {
  const real = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk === 'string') {
      const cb = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
      if (cb) process.nextTick(cb);
      return true;
    }
    return real(chunk as never, ...(rest as never[]));
  });
  return () => {
    process.stdout.write = real;
  };
}

/** A minimal but complete EnvConfig for unit tests — no real resources. */
export function testEnv(): EnvConfig {
  return {
    key: 'staging',
    label: 'Staging',
    profile: 'test-profile',
    accountId: '111111111111',
    region: 'ap-south-1',
    ecr: {
      registry: '222222222222.dkr.ecr.ap-south-1.amazonaws.com',
      registryAccountId: '222222222222',
      backendRepo: 'backend-repo',
      migrateRepo: 'migrate-repo',
    },
    ecs: {
      cluster: 'test-cluster',
      service: 'test-service',
      backendTaskFamily: 'backend-family',
      flywayTaskFamily: 'flyway-family',
      backendContainer: 'backend-api',
      flywayContainer: 'flyway-migrate',
      executionRoleArn: 'arn:aws:iam::111111111111:role/ecs-execution',
      taskRoleArn: 'arn:aws:iam::111111111111:role/ecs-task',
      taskCpu: '512',
      taskMemory: '1024',
      containerPort: 3000,
    },
    rds: {
      instanceId: 'test-db',
      endpoint: 'test-db.example.internal',
      port: 5432,
      database: 'unitsync',
      user: 'app',
      passwordSecretArn:
        'arn:aws:secretsmanager:ap-south-1:111111111111:secret:test/database-password-abc123',
    },
    redis: { endpoint: 'test-redis.example.internal', port: 6379 },
    storage: {
      mediaBucket: 'test-media',
      uploadsBucket: 'test-uploads',
      reportsBucket: 'test-reports',
    },
    network: {
      subnets: ['subnet-1'],
      securityGroups: ['sg-1'],
      assignPublicIp: 'ENABLED',
    },
    logs: {
      backendGroupArn: 'arn:aws:logs:ap-south-1:111111111111:log-group:/ecs/test-backend',
      flywayGroupArn: 'arn:aws:logs:ap-south-1:111111111111:log-group:/ecs/test-flyway',
    },
    secrets: {
      runtimeArn: 'arn:aws:secretsmanager:ap-south-1:111111111111:secret:test/runtime-abc123',
      runtimeKeys: [
        'WHATSAPP_APP_SECRET',
        'WHATSAPP_VERIFY_TOKEN',
        'WHATSAPP_ACCESS_TOKEN',
        'WHATSAPP_APP_ID',
        'WHATSAPP_BUSINESS_ACCOUNT_ID',
        'WHATSAPP_PHONE_NUMBER_ID',
        'PLATFORM_TOTP_ENCRYPTION_KEY',
        'INTERNAL_OPS_TOKEN',
      ],
      databaseUrlArn:
        'arn:aws:secretsmanager:ap-south-1:111111111111:secret:test/database-url-abc123',
      redisAuthTokenArn:
        'arn:aws:secretsmanager:ap-south-1:111111111111:secret:test/redis-auth-abc123',
    },
    parameters: { whatsappPublicPhoneE164: '/test/config/WHATSAPP_PUBLIC_PHONE_E164' },
    alb: { targetGroupArn: 'arn:aws:elasticloadbalancing:...:targetgroup/test/1' },
    api: {
      baseHost: 'api.test.example',
      baseDomain: 'test.example',
      platformAdminHost: 'platform.test.example',
    },
    frontends: { deployEnabled: false, apps: {} },
  };
}

// Deliberately permissive so callers can type their handler's `input` param
// narrowly (e.g. `(input: { taskDefinition: string }) => ...`) without a
// contravariant assignability error; `send` always calls this with the real
// command input.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type HandlerFn = (input?: any) => unknown;
type Handler = HandlerFn | Record<string, unknown>;

/**
 * A scripted fake for AwsClients.ecs (and friends): `send` dispatches on the
 * command's constructor name. A handler may be a single value/function (used
 * for every call) or an array consumed one entry per call (the last entry
 * repeats). A function handler receives the command's `input` (so it can
 * derive a response from what was requested — e.g. keying a per-revision
 * DescribeTaskDefinition response off the requested ARN) and may throw to
 * simulate an SDK error.
 */
export function fakeClients(handlers: Record<string, Handler | Handler[]>): {
  clients: AwsClients;
  calls: Array<{ name: string; input: unknown }>;
} {
  const remaining = new Map<string, Handler[]>();
  for (const [name, handler] of Object.entries(handlers)) {
    remaining.set(name, Array.isArray(handler) ? [...handler] : [handler]);
  }
  const calls: Array<{ name: string; input: unknown }> = [];

  const send = (command: { constructor: { name: string }; input?: unknown }) => {
    const name = command.constructor.name;
    calls.push({ name, input: command.input });
    const queue = remaining.get(name);
    if (!queue || queue.length === 0) {
      return Promise.reject(new Error(`fakeClients: no handler for ${name}`));
    }
    const entry = queue.length > 1 ? queue.shift() : queue[0];
    try {
      const value = typeof entry === 'function' ? entry(command.input) : entry;
      return Promise.resolve(value);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  };

  const client = { send };
  const clients = {
    ecs: client,
    ecr: client,
    logs: client,
    elb: client,
    rds: client,
    secrets: client,
    ssm: client,
    sts: client,
  } as unknown as AwsClients;

  return { clients, calls };
}

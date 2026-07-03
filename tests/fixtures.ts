import type { AwsClients } from '../src/aws/clients.js';
import type { EnvConfig } from '../src/config/environments.js';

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
    },
    rds: {
      instanceId: 'test-db',
      endpoint: 'test-db.example.internal',
      port: 5432,
      database: 'unitsync',
      user: 'app',
    },
    network: {
      subnets: ['subnet-1'],
      securityGroups: ['sg-1'],
      assignPublicIp: 'ENABLED',
    },
    logs: { backendGroup: '/ecs/test-backend' },
    secrets: { runtime: '/test/runtime' },
    alb: { targetGroupArn: 'arn:aws:elasticloadbalancing:...:targetgroup/test/1' },
    api: { baseHost: 'api.test.example' },
    frontends: { deployEnabled: false },
  };
}

type HandlerFn = () => unknown;
type Handler = HandlerFn | Record<string, unknown>;

/**
 * A scripted fake for AwsClients.ecs (and friends): `send` dispatches on the
 * command's constructor name. A handler may be a single value/function (used
 * for every call) or an array consumed one entry per call (the last entry
 * repeats). A function handler may throw to simulate an SDK error.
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
      const value = typeof entry === 'function' ? entry() : entry;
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
    sts: client,
  } as unknown as AwsClients;

  return { clients, calls };
}

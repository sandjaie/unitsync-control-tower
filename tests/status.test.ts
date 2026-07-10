import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchStatusSnapshot, showStatus, frontendRowCells } from '../cli/src/commands/status.js';
import { runningTasks } from '../backend/src/aws/status.js';
import { resolveEnv, type EnvConfig } from '../backend/src/config/environments.js';
import type { FrontendStatus } from '../backend/src/commands/status.js';
import { fakeClients, testEnv } from './fixtures.js';

// Minimal AWS stub: backend fetchers resolve to benign shapes so the snapshot
// builds; we only assert on `frontends`. cloudfront/s3 vary per test.
function stubClients(over: Partial<Record<'s3' | 'cloudfront', unknown>> = {}) {
  return {
    s3: over.s3 ?? { send: () => Promise.resolve({ Metadata: {}, LastModified: undefined }) },
    cloudfront: over.cloudfront ?? { send: () => Promise.resolve({ Distribution: {} }) },
    ecs: { send: () => Promise.resolve({ services: [{}], taskArns: [], tasks: [] }) },
    ecr: { send: () => Promise.resolve({}) },
    rds: { send: () => Promise.resolve({ DBInstances: [{ DBInstanceStatus: 'available' }] }) },
  } as never;
}
const smokeFn = () => Promise.resolve({ ok: true, results: [] });

describe('ECS task details', () => {
  it('reports the task placement and the backend container image actually running', async () => {
    const env = testEnv();
    const digest = `sha256:${'a'.repeat(64)}`;
    const { clients } = fakeClients({
      ListTasksCommand: { taskArns: ['arn:aws:ecs:region:account:task/cluster/task-1'] },
      DescribeTasksCommand: {
        tasks: [{
          taskArn: 'arn:aws:ecs:region:account:task/cluster/task-1',
          taskDefinitionArn: 'arn:aws:ecs:region:account:task-definition/backend-family:42',
          lastStatus: 'RUNNING',
          healthStatus: 'HEALTHY',
          availabilityZone: 'ap-south-1a',
          launchType: 'FARGATE',
          platformVersion: '1.4.0',
          cpu: '512',
          memory: '1024',
          startedAt: new Date('2026-07-10T10:00:00.000Z'),
          containers: [
            { name: 'sidecar', image: 'sidecar:latest' },
            {
              name: env.ecs.backendContainer,
              lastStatus: 'RUNNING',
              image: `${env.ecr.registry}/${env.ecr.backendRepo}:release`,
              imageDigest: digest,
            },
          ],
        }],
      },
    });

    assert.deepEqual(await runningTasks(clients, env), [{
      taskArn: 'arn:aws:ecs:region:account:task/cluster/task-1',
      taskDef: 'arn:aws:ecs:region:account:task-definition/backend-family:42',
      lastStatus: 'RUNNING',
      health: 'HEALTHY',
      startedAt: '2026-07-10T10:00:00.000Z',
      availabilityZone: 'ap-south-1a',
      launchType: 'FARGATE',
      platformVersion: '1.4.0',
      cpu: '512',
      memory: '1024',
      containerStatus: 'RUNNING',
      containerImage: `${env.ecr.registry}/${env.ecr.backendRepo}:release`,
      containerImageDigest: digest,
    }]);
  });
});

// Real staging env (so the backend fetchers have every field they read),
// overriding only `frontends` for the two provisioned apps.
function envWith(deployEnabled: boolean): EnvConfig {
  return {
    ...resolveEnv('staging'),
    frontends: {
      deployEnabled,
      apps: {
        cac: { bucket: 'b-cac', distributionId: 'E-cac' },
        platform: { bucket: 'b-plat', distributionId: 'E-plat' },
      },
    },
  } as unknown as EnvConfig;
}

describe('frontendStatuses (via fetchStatusSnapshot)', () => {
  it('returns [] when deployEnabled is false', async () => {
    const snap = await fetchStatusSnapshot(stubClients(), envWith(false), { smokeFn });
    assert.deepEqual(snap.frontends, []);
  });

  it('covers only provisioned apps', async () => {
    const snap = await fetchStatusSnapshot(stubClients(), envWith(true), { smokeFn });
    assert.deepEqual(
      snap.frontends.map((f) => f.key).sort(),
      ['cac', 'platform'],
    );
  });

  it('maps a stamped app: version from uct-version meta, lastModified ISO, cloudfront fields', async () => {
    const when = new Date('2026-07-06T09:00:00.000Z');
    const clients = stubClients({
      s3: { send: () => Promise.resolve({ Metadata: { 'uct-version': '0.15.0+develop.f28e0a7' }, LastModified: when }) },
      cloudfront: { send: () => Promise.resolve({ Distribution: { Status: 'Deployed', DistributionConfig: { Enabled: true } } }) },
    });
    const snap = await fetchStatusSnapshot(clients, envWith(true), { smokeFn });
    const cac = snap.frontends.find((f) => f.key === 'cac')!;
    assert.equal(cac.version, '0.15.0+develop.f28e0a7');
    assert.equal(cac.lastModified, when.toISOString());
    assert.deepEqual(cac.cloudfront, { status: 'Deployed', enabled: true, invalidating: false });
    assert.equal(cac.error, undefined);
  });

  it('unstamped app → version null (no uct-version meta)', async () => {
    const snap = await fetchStatusSnapshot(stubClients(), envWith(true), { smokeFn });
    assert.equal(snap.frontends[0]!.version, null);
    assert.equal(snap.frontends[0]!.lastModified, null);
  });

  it('a per-app throw sets .error and does NOT reject the whole call', async () => {
    const clients = stubClients({ s3: { send: () => Promise.reject(new Error('AccessDenied')) } });
    const snap = await fetchStatusSnapshot(clients, envWith(true), { smokeFn });
    assert.equal(snap.frontends.length, 2);
    for (const f of snap.frontends) assert.match(f.error ?? '', /AccessDenied/);
  });

  it('the snapshot carries frontends so showStatus can destructure it (trap A)', async () => {
    const snap = await fetchStatusSnapshot(stubClients(), envWith(true), { smokeFn });
    assert.ok('frontends' in snap, 'StatusSnapshot must expose frontends');
    assert.ok(Array.isArray(snap.frontends));
  });

  it('--json output includes the frontends array (trap B)', async () => {
    const chunks: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    (process.stdout as unknown as { write: (s: string) => boolean }).write = (s: string) => {
      chunks.push(s);
      return true;
    };
    try {
      const clients = stubClients({
        s3: { send: () => Promise.resolve({ Metadata: { 'uct-version': '0.15.0+develop.f28e0a7' }, LastModified: new Date() }) },
        cloudfront: { send: () => Promise.resolve({ Distribution: { Status: 'Deployed', DistributionConfig: { Enabled: true } } }) },
      });
      await showStatus(clients, envWith(true), true, { smokeFn });
    } finally {
      (process.stdout as unknown as { write: typeof orig }).write = orig;
    }
    const parsed = JSON.parse(chunks.join('')) as { frontends: { key: string; version: string }[] };
    assert.ok(Array.isArray(parsed.frontends), 'json must include frontends[]');
    assert.equal(parsed.frontends.find((f) => f.key === 'cac')!.version, '0.15.0+develop.f28e0a7');
  });
});

describe('frontendRowCells', () => {
  const NOW = new Date('2026-07-06T12:00:00.000Z').getTime();
  const fs = (over: Partial<FrontendStatus>): FrontendStatus => ({
    key: 'cac',
    version: null,
    lastModified: null,
    cloudfront: { status: undefined, enabled: undefined, invalidating: false },
    ...over,
  });

  it('pads the key, falls back version→not yet stamped, age→—, cf→CF —', () => {
    const cells = frontendRowCells(fs({}), NOW);
    assert.equal(cells.key, 'cac      '); // padEnd(9)
    assert.equal(cells.version, 'not yet stamped');
    assert.equal(cells.age, '—');
    assert.equal(cells.cf, 'CF —');
    assert.equal(cells.error, null);
  });

  it('formats a stamped, recently-deployed, Deployed app', () => {
    const cells = frontendRowCells(
      fs({
        version: '0.15.0+develop.f28e0a7',
        lastModified: '2026-07-06T10:00:00.000Z', // 2h before NOW
        cloudfront: { status: 'Deployed', enabled: true, invalidating: false },
      }),
      NOW,
    );
    assert.equal(cells.version, '0.15.0+develop.f28e0a7');
    assert.match(cells.age, /^2h .* ago$/);
    assert.equal(cells.cf, 'CF Deployed');
  });

  it('shows "CF invalidating" while an invalidation is propagating, over the config status', () => {
    // Config says Deployed but the cache bust is still in flight — edges may
    // serve the old index.html, so the row must warn 'invalidating', not 'Deployed'.
    const cells = frontendRowCells(
      fs({ cloudfront: { status: 'Deployed', enabled: true, invalidating: true } }),
      NOW,
    );
    assert.equal(cells.cf, 'CF invalidating');
  });

  it('surfaces the error string in the error cell', () => {
    const cells = frontendRowCells(fs({ error: 'AccessDenied' }), NOW);
    assert.equal(cells.error, 'AccessDenied');
  });
});

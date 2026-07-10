import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { callerReference, assertDistribution, invalidateIndex, distributionStatus } from '../backend/src/aws/cloudfront.js';

describe('callerReference', () => {
  it('embeds the short sha, index, and nonce', () => {
    assert.equal(callerReference('c9df61cabc', 0, 'z9'), 'uct-c9df61c-0-z9');
  });

  it('differs for two runs (different nonce) so CloudFront never returns a stale idempotent retry', () => {
    assert.notEqual(callerReference('c9df61cabc', 0, 'aaa'), callerReference('c9df61cabc', 0, 'bbb'));
  });
});

describe('assertDistribution', () => {
  it('resolves without throwing when cloudfront.send succeeds', async () => {
    const clients = { cloudfront: { send: () => Promise.resolve({}) } } as never;
    await assert.doesNotReject(() => assertDistribution(clients, 'E1QGCHT7WN13S0'));
  });

  it('wraps a send failure with an enable_frontend_deploy hint', async () => {
    const clients = {
      cloudfront: { send: () => Promise.reject(new Error('AccessDenied')) },
    } as never;
    await assert.rejects(
      () => assertDistribution(clients, 'E1QGCHT7WN13S0'),
      (err: Error) => {
        assert.match(err.message, /enable_frontend_deploy/);
        return true;
      },
    );
  });
});

describe('invalidateIndex', () => {
  it('sends a single /index.html path and returns the id', async () => {
    let sent: Record<string, unknown> | undefined;
    const clients = {
      cloudfront: {
        send: (cmd: { input: Record<string, unknown> }) => {
          sent = cmd.input;
          return Promise.resolve({ Invalidation: { Id: 'I2J3K4L5' } });
        },
      },
    } as never;
    const id = await invalidateIndex(clients, 'E1QGCHT7WN13S0', 'uct-c9df61c-0');
    assert.equal(id, 'I2J3K4L5');
    const batch = (sent as { InvalidationBatch: { Paths: { Items: string[]; Quantity: number } } })
      .InvalidationBatch;
    assert.deepEqual(batch.Paths.Items, ['/index.html']);
    assert.equal(batch.Paths.Quantity, 1);
  });

  it('throws if the SDK returns no invalidation id', async () => {
    const clients = { cloudfront: { send: () => Promise.resolve({}) } } as never;
    await assert.rejects(() => invalidateIndex(clients, 'E1QGCHT7WN13S0', 'uct-c9df61c-0'));
  });
});

describe('distributionStatus', () => {
  it('maps Status, DistributionConfig.Enabled, and invalidating from GetDistribution', async () => {
    const clients = {
      cloudfront: {
        send: () =>
          Promise.resolve({
            Distribution: {
              Status: 'Deployed',
              DistributionConfig: { Enabled: true },
              InProgressInvalidationBatches: 0,
            },
          }),
      },
    } as never;
    const out = await distributionStatus(clients, 'E1QGCHT7WN13S0');
    assert.equal(out.status, 'Deployed');
    assert.equal(out.enabled, true);
    assert.equal(out.invalidating, false);
  });

  it('reports invalidating=true when an invalidation batch is still in progress', async () => {
    const clients = {
      cloudfront: {
        send: () =>
          Promise.resolve({ Distribution: { Status: 'Deployed', InProgressInvalidationBatches: 1 } }),
      },
    } as never;
    const out = await distributionStatus(clients, 'E1QGCHT7WN13S0');
    // Config is 'Deployed' but the /index.html invalidation is still propagating —
    // edges may still serve the old version; invalidating must reflect that.
    assert.equal(out.invalidating, true);
  });

  it('degrades to undefined/false fields when the SDK omits them', async () => {
    const clients = { cloudfront: { send: () => Promise.resolve({}) } } as never;
    const out = await distributionStatus(clients, 'E1QGCHT7WN13S0');
    assert.equal(out.status, undefined);
    assert.equal(out.enabled, undefined);
    assert.equal(out.invalidating, false);
  });
});

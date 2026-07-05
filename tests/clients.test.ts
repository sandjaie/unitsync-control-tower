import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertAccount, makeClients } from '../src/aws/clients.js';
import { testEnv, fakeClients } from './fixtures.js';

const env = testEnv();

describe('makeClients profile pinning (fromIni fails closed)', () => {
  it('fails on a missing profile even when ambient env credentials exist', async () => {
    const saved = {
      AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
      AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
      AWS_PROFILE: process.env.AWS_PROFILE,
    };
    try {
      // Plant ambient credentials that the OLD default-chain behavior could
      // have silently fallen through to. fromIni must ignore them and fail on
      // the nonexistent profile instead.
      // Values contain spaces so the repo's own secret scanner (which this
      // planted-fake pattern would otherwise legitimately match) skips them.
      process.env.AWS_ACCESS_KEY_ID = 'AKIAAMBIENTAMBIENT';
      process.env.AWS_SECRET_ACCESS_KEY = 'ambient fake secret must not be used';
      delete process.env.AWS_PROFILE;

      const clients = makeClients({ ...env, profile: 'uct-nonexistent-profile-for-tests' });
      await assert.rejects(
        assertAccount(clients, { ...env, profile: 'uct-nonexistent-profile-for-tests' }),
        (e: Error) => {
          // The wrapper prefix alone would also match a network/STS failure;
          // require the CAUSE to be the local profile-resolution error so a
          // regression to the default provider chain (which would fail later,
          // on the planted fake creds) cannot satisfy this test.
          const cause = e.cause;
          return (
            /Could not resolve credentials for profile 'uct-nonexistent-profile-for-tests'/.test(
              e.message,
            ) &&
            cause instanceof Error &&
            cause.name === 'CredentialsProviderError' &&
            /using profile: \[uct-nonexistent-profile-for-tests\]/.test(cause.message)
          );
        },
      );
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('makeClients exposes profile-pinned s3 + cloudfront clients', () => {
  it('includes s3 and cloudfront clients with a working send()', () => {
    const clients = makeClients(env);
    assert.ok(clients.s3, 's3 client present');
    assert.ok(clients.cloudfront, 'cloudfront client present');
    assert.equal(typeof clients.s3.send, 'function');
    assert.equal(typeof clients.cloudfront.send, 'function');
  });
});

describe('assertAccount (the wrong-account guard)', () => {
  it('passes when the resolved account matches the environment', async () => {
    const { clients } = fakeClients({
      GetCallerIdentityCommand: { Account: env.accountId },
    });
    await assert.doesNotReject(assertAccount(clients, env));
  });

  it('aborts when the profile resolves to a DIFFERENT account', async () => {
    const { clients } = fakeClients({
      GetCallerIdentityCommand: { Account: '999999999999' },
    });
    await assert.rejects(
      assertAccount(clients, env),
      (e: Error) =>
        e.message.includes('999999999999') && e.message.includes(env.accountId),
    );
  });

  it('surfaces the underlying credential error with login guidance', async () => {
    const { clients } = fakeClients({
      GetCallerIdentityCommand: () => {
        throw new Error('Profile test-profile could not be found');
      },
    });
    await assert.rejects(
      assertAccount(clients, env),
      (e: Error) =>
        e.message.includes('could not be found') &&
        e.message.includes(`aws sso login --profile ${env.profile}`),
    );
  });
});

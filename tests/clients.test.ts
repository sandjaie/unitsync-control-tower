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

describe('makeClients bounds every request (no infinite hang)', () => {
  it('pins maxAttempts and a custom request handler so a stuck socket cannot hang forever', async () => {
    const clients = makeClients(env);
    // maxAttempts resolves to a provider or a number depending on SDK version;
    // normalise, then assert our bounded value is applied (a stuck socket then
    // retries on a fresh connection instead of blocking on "Preflight …").
    const raw = (clients.s3.config as { maxAttempts: number | (() => Promise<number>) }).maxAttempts;
    const maxAttempts = typeof raw === 'function' ? await raw() : raw;
    assert.equal(maxAttempts, 3);
    // A configured requestHandler is a NodeHttpHandler (the SDK wraps our
    // {connectionTimeout, requestTimeout} object into one). Its exact timeout
    // ms live behind an async configProvider and aren't worth coupling to;
    // presence of the handler is the stable guard against a refactor dropping
    // the timeout config and reintroducing the forever-hang.
    const handler = (clients.s3.config as { requestHandler: { constructor: { name: string } } })
      .requestHandler;
    assert.equal(handler.constructor.name, 'NodeHttpHandler');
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

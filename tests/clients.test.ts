import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertAccount } from '../src/aws/clients.js';
import { testEnv, fakeClients } from './fixtures.js';

const env = testEnv();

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

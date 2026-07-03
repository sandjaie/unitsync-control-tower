import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ecrLogin } from '../src/aws/ecr.js';
import { testEnv, fakeClients } from './fixtures.js';

const env = testEnv();

describe('ecrLogin', () => {
  it('decodes the user:password authorization token', async () => {
    const token = Buffer.from('AWS:tok-value', 'utf8').toString('base64');
    const { clients } = fakeClients({
      GetAuthorizationTokenCommand: { authorizationData: [{ authorizationToken: token }] },
    });
    const login = await ecrLogin(clients, env);
    assert.equal(login.username, 'AWS');
    assert.equal(login.password, 'tok-value');
    assert.equal(login.registry, env.ecr.registry);
  });

  it('throws on a malformed token instead of producing garbage credentials', async () => {
    const token = Buffer.from('no-separator-here', 'utf8').toString('base64');
    const { clients } = fakeClients({
      GetAuthorizationTokenCommand: { authorizationData: [{ authorizationToken: token }] },
    });
    await assert.rejects(ecrLogin(clients, env), /malformed/);
  });

  it('throws when no token is returned', async () => {
    const { clients } = fakeClients({ GetAuthorizationTokenCommand: { authorizationData: [] } });
    await assert.rejects(ecrLogin(clients, env), /no token/);
  });
});

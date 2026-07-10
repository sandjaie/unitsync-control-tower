import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { flywayTaskLog } from '../backend/src/aws/logs.js';
import { fakeClients, testEnv } from './fixtures.js';

describe('flywayTaskLog', () => {
  it('waits for the complete JSON output on the exact task stream', async () => {
    const { clients, calls } = fakeClients({
      FilterLogEventsCommand: [
        { events: [] },
        { events: [{ message: '{"schemaVersion":"0298","migrations":[],"operation":"info"}' }] },
      ],
    });
    const output = await flywayTaskLog(
      clients,
      testEnv(),
      'arn:aws:ecs:ap-south-1:1:task/test-cluster/task-123',
      { attempts: 2, delayMs: 0 },
    );
    assert.match(output, /"schemaVersion":"0298"/);
    const input = calls[1]?.input as { logGroupName?: string; logStreamNames?: string[] };
    assert.equal(input.logGroupName, '/ecs/test-flyway');
    assert.deepEqual(input.logStreamNames, ['flyway/flyway-migrate/task-123']);
  });

  it('does not hide permission or configuration failures', async () => {
    const { clients } = fakeClients({
      FilterLogEventsCommand: () => {
        throw Object.assign(new Error('denied'), { name: 'AccessDeniedException' });
      },
    });
    await assert.rejects(
      flywayTaskLog(clients, testEnv(), 'arn:aws:ecs:x:1:task/abc', { attempts: 1, delayMs: 0 }),
      /denied/,
    );
  });
});

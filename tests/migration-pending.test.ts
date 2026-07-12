import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { scanPendingMigrations } from '../backend/src/commands/migration-safety.js';
import { captureReporter } from '../backend/src/reporter.js';
import { fakeClients, testEnv } from './fixtures.js';

describe('scanPendingMigrations (Flyway history is authoritative)', () => {
  let root: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'uct-pending-'));
    const migrations = join(root, 'backend/src/db/migrations');
    mkdirSync(migrations, { recursive: true });
    writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
    writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
    writeFileSync(join(migrations, 'V0298__already_applied.sql'), 'DROP TABLE historical_table;\n');
    writeFileSync(join(migrations, 'V0299__actually_pending.sql'), 'ALTER TABLE residents DROP COLUMN legacy;\n');
  });

  after(() => rmSync(root, { recursive: true, force: true }));

  it('scans only Pending rows and ignores destructive SQL already applied to the DB', async () => {
    const info = JSON.stringify({
      schemaVersion: '0298',
      migrations: [
        { category: 'Versioned', state: 'Success', filepath: '/flyway/sql/V0298__already_applied.sql' },
        { category: 'Versioned', state: 'Pending', filepath: '/flyway/sql/V0299__actually_pending.sql' },
      ],
      operation: 'info',
    });
    const { clients } = fakeClients({
      DescribeSecretCommand: {},
      RegisterTaskDefinitionCommand: { taskDefinition: { taskDefinitionArn: 'arn:task-definition/flyway:9' } },
      RunTaskCommand: { tasks: [{ taskArn: 'arn:aws:ecs:x:1:task/cluster/task-123' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 0 }] }],
      },
      FilterLogEventsCommand: { events: [{ message: info }] },
    });
    const { reporter, events } = captureReporter();
    const result = await scanPendingMigrations(
      clients,
      testEnv(),
      { kind: 'local', path: root },
      `repo@sha256:${'a'.repeat(64)}`,
      reporter,
    );

    assert.deepEqual(result.scannedFiles, ['backend/src/db/migrations/V0299__actually_pending.sql']);
    assert.deepEqual(result.findings.map((finding) => finding.rule), ['DROP COLUMN']);
    assert.equal(result.schemaVersion, '0298');
    assert.equal(result.flywayTaskDefinitionArn, 'arn:task-definition/flyway:9');
    assert.equal(events.some((event) => event.t === 'done' && event.stage === 'migration-plan'), true);
  });

  it('fails closed when Flyway reports a pending migration absent from the selected source', async () => {
    const info = JSON.stringify({
      schemaVersion: '0298',
      migrations: [
        { category: 'Versioned', state: 'Pending', filepath: '/flyway/sql/V0300__ghost.sql' },
      ],
      operation: 'info',
    });
    const { clients } = fakeClients({
      DescribeSecretCommand: {},
      RegisterTaskDefinitionCommand: { taskDefinition: { taskDefinitionArn: 'arn:task-definition/flyway:9' } },
      RunTaskCommand: { tasks: [{ taskArn: 'arn:aws:ecs:x:1:task/cluster/task-123' }] },
      DescribeTasksCommand: {
        tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'flyway-migrate', exitCode: 0 }] }],
      },
      FilterLogEventsCommand: { events: [{ message: info }] },
    });
    const { reporter } = captureReporter();
    await assert.rejects(
      () =>
        scanPendingMigrations(
          clients,
          testEnv(),
          { kind: 'local', path: root },
          `repo@sha256:${'a'.repeat(64)}`,
          reporter,
        ),
      /absent from selected source/,
    );
  });
});

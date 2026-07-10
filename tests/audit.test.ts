import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  recordAudit,
  configureAudit,
  auditLogPath,
  buildDeployAuditRecord,
  buildFrontendDeployAuditRecord,
  type AuditInput,
  type AuditRecord,
} from '../backend/src/audit.js';
import type { DeployResult } from '../backend/src/commands/deploy.js';
import type { FrontendDeployResult } from '../backend/src/commands/deploy-frontend.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'uct-audit-'));
  process.env.UCT_AUDIT_DIR = dir;
  configureAudit({ echo: false });
});

afterEach(() => {
  delete process.env.UCT_AUDIT_DIR;
  rmSync(dir, { recursive: true, force: true });
});

const input: AuditInput = {
  timestamp: '2026-07-03T10:00:00.000Z',
  user: 'operator',
  env: 'staging',
  action: 'deploy',
  ok: false,
  failedStage: 'circuit-breaker-rollback',
  images: ['reg/backend@sha256:abc'],
  gitSha: 'f'.repeat(40),
  preDeployLive: 'arn:td/backend-family:41',
  deployedTaskDef: 'arn:td/backend-family:42',
  rolledBackTo: 'arn:td/backend-family:41',
};

function readLines(): AuditRecord[] {
  return readFileSync(auditLogPath(), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as AuditRecord);
}

describe('audit trail', () => {
  it('appends one parseable JSON line per record', () => {
    recordAudit(input);
    recordAudit({ ...input, action: 'prune', ok: true, detail: 'keep 20; deregistered 3' });

    const [first, second] = readLines();
    assert.equal(first?.action, 'deploy');
    assert.equal(first?.failedStage, 'circuit-breaker-rollback');
    assert.equal(first?.gitSha, 'f'.repeat(40));
    assert.equal(first?.rolledBackTo, 'arn:td/backend-family:41');
    assert.equal(second?.action, 'prune');
    assert.equal(second?.ok, true);
  });

  it('stamps timestamp and user when the caller does not supply them', () => {
    recordAudit({ env: 'staging', action: 'rollback', ok: true });
    const [record] = readLines();
    assert.match(record?.timestamp ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    assert.equal(typeof record?.user, 'string');
    assert.notEqual(record?.user, '');
  });

  it('truncates unbounded detail text', () => {
    recordAudit({ env: 'staging', action: 'prune', ok: false, detail: 'x'.repeat(2000) });
    const [record] = readLines();
    assert.equal(record?.detail?.length, 500);
  });

  it('echoes the record on stdout when configured for CI', () => {
    const written: string[] = [];
    const realWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    });
    try {
      configureAudit({ echo: true });
      recordAudit(input);
    } finally {
      process.stdout.write = realWrite;
      configureAudit({ echo: false });
    }
    const echoed = written.join('');
    assert.equal((JSON.parse(echoed) as AuditRecord).deployedTaskDef, 'arn:td/backend-family:42');
  });

  it('never throws — not on a failed write, not on a failed echo', () => {
    process.env.UCT_AUDIT_DIR = '/dev/null/not-a-dir';
    assert.doesNotThrow(() => recordAudit(input));

    process.env.UCT_AUDIT_DIR = dir;
    const realWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => {
      throw new Error('EPIPE: broken pipe');
    });
    try {
      configureAudit({ echo: true });
      assert.doesNotThrow(() => recordAudit(input));
    } finally {
      process.stdout.write = realWrite;
      configureAudit({ echo: false });
    }
    // The file write still landed even though the echo failed (the earlier
    // unwritable-dir record never reached this fresh directory).
    assert.equal(readLines().length, 1);
  });
});

describe('buildDeployAuditRecord', () => {
  const failed: DeployResult = {
    ok: false,
    failedStage: 'rollout-timeout',
    deployedTaskDef: 'arn:td/backend-family:42',
    preDeployLive: 'arn:td/backend-family:41',
  };

  it('maps a failed DeployResult field-for-field', () => {
    const record = buildDeployAuditRecord({
      envKey: 'staging',
      action: 'deploy',
      result: failed,
      images: ['reg/backend@sha256:abc', 'reg/migrate@sha256:def'],
      gitSha: 'a'.repeat(40),
    });
    assert.deepEqual(record, {
      env: 'staging',
      action: 'deploy',
      ok: false,
      failedStage: 'rollout-timeout',
      images: ['reg/backend@sha256:abc', 'reg/migrate@sha256:def'],
      gitSha: 'a'.repeat(40),
      preDeployLive: 'arn:td/backend-family:41',
      deployedTaskDef: 'arn:td/backend-family:42',
    });
  });

  it('maps a successful migrate-only result without service fields', () => {
    const record = buildDeployAuditRecord({
      envKey: 'staging',
      action: 'migrate',
      result: { ok: true },
      images: ['reg/migrate@sha256:def'],
    });
    assert.deepEqual(record, {
      env: 'staging',
      action: 'migrate',
      ok: true,
      images: ['reg/migrate@sha256:def'],
    });
  });
});

describe('buildFrontendDeployAuditRecord', () => {
  it('summarizes an all-ok run with action:deploy, ok:true, and per-app detail', () => {
    const results: FrontendDeployResult[] = [
      {
        key: 'cac',
        ok: true,
        bucket: 'uct-cac-staging',
        distributionId: 'E1QGCHT7WN13S0',
        uploaded: 12,
        deleted: 3,
        invalidationId: 'I2J3K4L5',
      },
    ];
    const record = buildFrontendDeployAuditRecord({
      envKey: 'staging',
      results,
      sourceRefLabel: 'develop (tip)',
    });
    assert.equal(record.env, 'staging');
    assert.equal(record.action, 'deploy');
    assert.equal(record.ok, true);
    assert.deepEqual(record.components, ['cac']);
    assert.equal(record.sourceRefLabel, 'develop (tip)');
    assert.match(
      record.detail ?? '',
      /cac: deployed 12 file\(s\), deleted 3; bucket=uct-cac-staging dist=E1QGCHT7WN13S0 inv=I2J3K4L5/,
    );
  });

  it('reports ok:false and the failed stage when any app failed', () => {
    const results: FrontendDeployResult[] = [
      { key: 'cac', ok: true, bucket: 'b1', distributionId: 'd1', invalidationId: 'i1' },
      { key: 'platform', ok: false, failedStage: 'sync', bucket: 'b2', reason: 'AccessDenied' },
    ];
    const record = buildFrontendDeployAuditRecord({ envKey: 'staging', results });
    assert.equal(record.ok, false);
    assert.equal(record.action, 'deploy');
    assert.deepEqual(record.components, ['cac', 'platform']);
    assert.equal(record.failedStage, 'sync');
    assert.match(record.detail ?? '', /platform: failed at sync; bucket=b2 dist=- — AccessDenied/);
  });

  it('records the deployed artifact key when given (from-artifact deploy, no rebuild)', () => {
    const results: FrontendDeployResult[] = [{ key: 'cac', ok: true, bucket: 'b1', distributionId: 'd1' }];
    const record = buildFrontendDeployAuditRecord({
      envKey: 'staging',
      results,
      artifact: 'frontend/cac/develop-abc1234-staging.tar.gz',
    });
    assert.equal(record.artifact, 'frontend/cac/develop-abc1234-staging.tar.gz');
  });

  it('omits artifact entirely (never a literal undefined prop) when not given', () => {
    const results: FrontendDeployResult[] = [{ key: 'cac', ok: true, bucket: 'b1', distributionId: 'd1' }];
    const record = buildFrontendDeployAuditRecord({ envKey: 'staging', results });
    assert.equal('artifact' in record, false);
  });
});

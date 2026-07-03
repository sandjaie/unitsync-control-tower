import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordAudit, configureAudit, auditLogPath, type AuditRecord } from '../src/audit.js';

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

const record: AuditRecord = {
  timestamp: '2026-07-03T10:00:00.000Z',
  env: 'staging',
  action: 'deploy',
  ok: false,
  failedStage: 'circuit-breaker-rollback',
  images: ['reg/backend@sha256:abc'],
  preDeployLive: 'arn:td/backend-family:41',
  deployedTaskDef: 'arn:td/backend-family:42',
  rolledBackTo: 'arn:td/backend-family:41',
};

describe('audit trail', () => {
  it('appends one parseable JSON line per record', () => {
    recordAudit(record);
    recordAudit({ ...record, action: 'prune', ok: true, detail: 'keep 20; deregistered 3' });

    const lines = readFileSync(auditLogPath(), 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    const first = JSON.parse(lines[0] ?? '') as AuditRecord;
    assert.equal(first.action, 'deploy');
    assert.equal(first.failedStage, 'circuit-breaker-rollback');
    assert.equal(first.rolledBackTo, 'arn:td/backend-family:41');
    const second = JSON.parse(lines[1] ?? '') as AuditRecord;
    assert.equal(second.action, 'prune');
    assert.equal(second.ok, true);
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
      recordAudit(record);
    } finally {
      process.stdout.write = realWrite;
      configureAudit({ echo: false });
    }
    const echoed = written.join('');
    assert.equal((JSON.parse(echoed) as AuditRecord).deployedTaskDef, 'arn:td/backend-family:42');
  });

  it('never throws when the log cannot be written', () => {
    process.env.UCT_AUDIT_DIR = '/dev/null/not-a-dir';
    assert.doesNotThrow(() => recordAudit(record));
  });
});

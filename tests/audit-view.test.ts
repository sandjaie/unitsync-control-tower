import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildFrontendDeployAuditRecord, type AuditRecord } from '../backend/src/audit.js';
import { auditView } from '../web/src/lib/audit-view.js';

const base: AuditRecord = {
  timestamp: '2026-07-10T16:04:15.245Z',
  user: 'operator',
  env: 'staging',
  action: 'deploy',
  ok: true,
};

describe('auditView', () => {
  it('identifies a backend release and explains the live revision', () => {
    const view = auditView({
      ...base,
      gitSha: 'ae4bc9bfcc5952bb365635b3c393dbc23d1d918e',
      sourceRefLabel: 'ae4bc9b',
      images: ['repo/backend@sha256:' + 'a'.repeat(64), 'repo/migrate@sha256:' + 'b'.repeat(64)],
      preDeployLive: 'arn:aws:ecs:region:account:task-definition/backend:10',
      deployedTaskDef: 'arn:aws:ecs:region:account:task-definition/backend:11',
    });

    assert.equal(view.title, 'Backend + migrations');
    assert.equal(view.version, 'ae4bc9b');
    assert.match(view.summary, /backend:11 is live and passed health checks/);
    assert.deepEqual(view.facts.slice(-2), [
      { label: 'Previous revision', value: 'arn:aws:ecs:region:account:task-definition/backend:10' },
      { label: 'Deployed revision', value: 'arn:aws:ecs:region:account:task-definition/backend:11' },
    ]);
    assert.deepEqual(view.facts.slice(2, 4), [
      { label: 'Backend image', value: 'repo/backend@sha256:' + 'a'.repeat(64) },
      { label: 'Migration image', value: 'repo/migrate@sha256:' + 'b'.repeat(64) },
    ]);
  });

  it('identifies a source-built CLI frontend record without an artifact key', () => {
    const record = buildFrontendDeployAuditRecord({
      envKey: 'staging',
      sourceRefLabel: 'develop (tip)',
      results: [{ key: 'platform', ok: true, uploaded: 8, deleted: 1, invalidationId: 'INV456' }],
    });
    const view = auditView({ ...base, ...record });

    assert.equal(view.title, 'Platform frontend');
    assert.equal(view.version, 'develop (tip)');
    assert.match(view.summary, /platform: deployed 8 file\(s\), deleted 1/);
  });

  it('identifies every frontend in a combined CLI run', () => {
    const record = buildFrontendDeployAuditRecord({
      envKey: 'staging',
      sourceRefLabel: 'develop (tip)',
      results: [
        { key: 'cac', ok: true, uploaded: 8, deleted: 1, invalidationId: 'INV1' },
        { key: 'platform', ok: true, uploaded: 6, deleted: 0, invalidationId: 'INV2' },
      ],
    });

    assert.equal(auditView({ ...base, ...record }).title, 'CAC + Platform frontends');
  });

  it('labels the sole migrate-only digest as a migration image', () => {
    const view = auditView({
      ...base,
      action: 'migrate',
      images: ['repo/migrate@sha256:' + 'c'.repeat(64)],
    });

    assert.deepEqual(view.facts, [
      { label: 'Environment', value: 'staging' },
      { label: 'Migration image', value: 'repo/migrate@sha256:' + 'c'.repeat(64) },
    ]);
  });

  it('recognizes a legacy source-built frontend record from its detail prefix', () => {
    const view = auditView({
      ...base,
      sourceRefLabel: 'develop (tip)',
      detail: 'platform:ok bucket=bucket dist=distribution inv=invalidation',
    });

    assert.equal(view.title, 'Platform frontend');
    assert.equal(view.version, 'develop (tip)');
  });

  it('recognizes every frontend in a successful combined legacy record', () => {
    const view = auditView({
      ...base,
      sourceRefLabel: 'develop (tip)',
      detail: 'cac:ok bucket=cac-bucket dist=cac-dist inv=cac-inv; platform:ok bucket=platform-bucket dist=platform-dist inv=platform-inv',
    });

    assert.equal(view.title, 'CAC + Platform frontends');
    assert.equal(view.result, 'Succeeded');
  });

  it('shows the failed component stage in a combined legacy record', () => {
    const view = auditView({
      ...base,
      ok: false,
      sourceRefLabel: 'develop (tip)',
      detail: 'cac:ok bucket=cac-bucket dist=cac-dist inv=cac-inv; platform:invalidate bucket=platform-bucket dist=platform-dist inv=-',
    });

    assert.equal(view.title, 'CAC + Platform frontends');
    assert.equal(view.result, 'Failed · CloudFront invalidation');
    assert.match(view.summary, /Stopped during CloudFront invalidation/);
  });

  it('names a frontend artifact and its exact failed stage', () => {
    const view = auditView({
      ...base,
      ok: false,
      failedStage: 'sync',
      artifact: 'frontend/cac/stg/1.9.0-develop.gabc1234.tar.gz',
      detail: 'cac: failed at sync — AccessDenied',
    });

    assert.equal(view.title, 'CAC frontend');
    assert.equal(view.version, '1.9.0-develop.gabc1234');
    assert.equal(view.result, 'Failed · S3 publish');
    assert.match(view.summary, /AccessDenied/);
  });

  it('makes legacy frontend fixture rows distinguishable instead of blank', () => {
    const view = auditView({
      ...base,
      ok: false,
      artifact: 'frontend/cac/develop-abc1234-staging.tar.gz',
      detail: 'cac:build bucket=- dist=- inv=-',
    });

    assert.equal(view.title, 'CAC frontend');
    assert.equal(view.version, 'develop-abc1234-staging');
    assert.equal(view.result, 'Failed · artifact download');
  });

  it('does not present an unverified manual rollback target as live', () => {
    const target = 'arn:aws:ecs:region:account:task-definition/backend:10';
    const view = auditView({
      ...base,
      action: 'rollback',
      ok: false,
      rolledBackTo: target,
      detail: 'revert did NOT verify',
    });

    assert.deepEqual(view.facts.at(-1), { label: 'Attempted rollback target', value: target });
  });

  it('describes every backend and maintenance outcome without an unknown stage', () => {
    const cases: readonly {
      record: AuditRecord;
      title: string;
      result: string;
      summary: RegExp;
    }[] = [
      {
        record: { ...base, ok: false, failedStage: 'circuit-breaker-rollback', rolledBackTo: 'arn:task/backend:10' },
        title: 'Backend service',
        result: 'Failed · circuit-breaker rollback',
        summary: /ECS returned to backend:10/,
      },
      {
        record: { ...base, ok: false, detail: 'threw: AccessDenied' },
        title: 'Backend service',
        result: 'Failed · operation error',
        summary: /Stopped during operation error\. AccessDenied\./,
      },
      {
        record: { ...base, action: 'migrate' },
        title: 'Database migrations',
        result: 'Succeeded',
        summary: /Flyway release completed successfully/,
      },
      {
        record: { ...base, action: 'migrate', ok: false, failedStage: 'migrate' },
        title: 'Database migrations',
        result: 'Failed · database migration',
        summary: /Migration stopped during database migration/,
      },
      {
        record: {
          ...base,
          action: 'rollback',
          preDeployLive: 'arn:task/backend:11',
          rolledBackTo: 'arn:task/backend:10',
        },
        title: 'Backend rollback',
        result: 'Succeeded',
        summary: /Service moved from backend:11 to backend:10/,
      },
      {
        record: { ...base, action: 'rollback', ok: false, detail: 'revert did NOT verify' },
        title: 'Backend rollback',
        result: 'Failed · rollback verification',
        summary: /Rollback did not verify/,
      },
      {
        record: { ...base, action: 'prune', detail: 'keep 20; deregistered 3' },
        title: 'Task-definition cleanup',
        result: 'Succeeded',
        summary: /keep 20; deregistered 3\./,
      },
      {
        record: { ...base, action: 'prune', ok: false, detail: 'AccessDenied' },
        title: 'Task-definition cleanup',
        result: 'Failed · task definition cleanup',
        summary: /AccessDenied\./,
      },
    ];

    for (const expected of cases) {
      const view = auditView(expected.record);
      assert.equal(view.title, expected.title);
      assert.equal(view.result, expected.result);
      assert.match(view.summary, expected.summary);
    }
  });
});

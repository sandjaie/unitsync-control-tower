import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AuditRecord } from '../backend/src/audit.js';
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
      { label: 'Previous revision', value: 'backend:10' },
      { label: 'Deployed revision', value: 'backend:11' },
    ]);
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
});

// tests/shared-config.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SHARED_ACCOUNT, ARTIFACTS_BUCKET } from '../src/config/shared.js';

describe('shared config', () => {
  it('exposes the shared account and artifacts bucket', () => {
    assert.equal(SHARED_ACCOUNT, '494506752611');
    assert.equal(ARTIFACTS_BUCKET, 'us-shared-ap-south-1-s3-artifacts-reg-01');
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { frontendStampBody } from '../backend/src/build/frontend-identity.js';
test('uses the canonical UnitSync build version verbatim', () => {
  const root = mkdtempSync(join(tmpdir(), 'uct-stamp-'));
  const stamp = frontendStampBody(
    { UNITSYNC_VERSION: '1.4.0-feature-billing-rbac.gabc1234', UNITSYNC_SOURCE_REF: 'feature/billing-rbac', UNITSYNC_COMMIT_SHA: 'abc1234def5678' },
    root,
  );
  assert.equal(stamp, '1.4.0-feature-billing-rbac.gabc1234');
});

test('does not stamp unpublished dev builds', () => {
  const root = mkdtempSync(join(tmpdir(), 'uct-nostamp-'));
  const stamp = frontendStampBody(
    { UNITSYNC_VERSION: 'dev', UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc1234' },
    root,
  );
  assert.equal(stamp, null);
});

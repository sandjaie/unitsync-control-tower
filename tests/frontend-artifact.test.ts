import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { artifactKey, artifactMetadata } from '../src/build/frontend-artifact.js';

describe('artifactKey', () => {
  it('builds the per-env key with the tagPrefix + sha7 stem', () => {
    assert.equal(
      artifactKey('platform', { kind: 'develop', sha: 'abc123f0000', label: 'develop (tip)' }, 'abc123f0000', 'staging'),
      'frontend/platform/develop-abc123f-staging.tar.gz',
    );
    assert.equal(
      artifactKey('cac', { kind: 'release', tag: 'v1.4.0', sha: '9f2b1c0000', label: 'v1.4.0' }, '9f2b1c0000', 'staging'),
      'frontend/cac/release-v1-4-0-9f2b1c0-staging.tar.gz',
    );
  });
});

describe('artifactMetadata', () => {
  it('maps the build identity env to uct-* object metadata', () => {
    const md = artifactMetadata(
      { UNITSYNC_SOURCE_REF: 'develop', UNITSYNC_COMMIT_SHA: 'abc123f0000', UNITSYNC_VERSION: '1.4.0' },
      '2026-07-09T00:00:00.000Z',
      'sandjaie',
    );
    assert.equal(md['uct-source-ref'], 'develop');
    assert.equal(md['uct-commit-sha'], 'abc123f0000');
    assert.equal(md['uct-version'], '1.4.0');
    assert.equal(md['uct-built-at'], '2026-07-09T00:00:00.000Z');
    assert.equal(md['uct-built-by'], 'sandjaie');
  });
});

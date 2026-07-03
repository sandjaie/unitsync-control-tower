import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { digestFromBuildMetadata } from '../src/build/docker.js';

describe('digestFromBuildMetadata', () => {
  it('reads the primary buildx image digest field', () => {
    const digest = `sha256:${'a'.repeat(64)}`;
    const parsed = digestFromBuildMetadata(JSON.stringify({ 'containerimage.digest': digest }));

    assert.equal(parsed, digest);
  });

  it('falls back to the descriptor digest field', () => {
    const digest = `sha256:${'b'.repeat(64)}`;
    const parsed = digestFromBuildMetadata(
      JSON.stringify({ 'containerimage.descriptor': { digest } }),
    );

    assert.equal(parsed, digest);
  });

  it('rejects missing or malformed digests', () => {
    assert.throws(
      () => digestFromBuildMetadata(JSON.stringify({ 'containerimage.digest': 'latest' })),
      /did not include an image digest/,
    );
    assert.throws(
      () => digestFromBuildMetadata(JSON.stringify({})),
      /did not include an image digest/,
    );
  });
});

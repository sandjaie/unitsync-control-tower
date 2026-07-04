import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { taggableRefOf } from '../src/commands/build.js';
import type { SourceRef } from '../src/build/source-ref.js';

describe('taggableRefOf (maps a resolved SourceRef to deployTag\'s narrower TaggableRef)', () => {
  it('maps every SourceRef kind to its correct TaggableRef, dropping sha/label but keeping the identifying field', () => {
    const cases: Array<[SourceRef, ReturnType<typeof taggableRefOf>]> = [
      [{ kind: 'develop', sha: 'a'.repeat(40), label: 'develop (tip)' }, { kind: 'develop' }],
      [
        { kind: 'release', tag: 'v1.4.2', sha: 'b'.repeat(40), label: 'v1.4.2' },
        { kind: 'release', tag: 'v1.4.2' },
      ],
      [
        { kind: 'branch', name: 'feature/foo', sha: 'c'.repeat(40), label: 'feature/foo' },
        { kind: 'branch', name: 'feature/foo' },
      ],
      [
        { kind: 'custom', value: 'deadbeef', sha: 'd'.repeat(40), label: 'deadbeef' },
        { kind: 'custom', value: 'deadbeef' },
      ],
      [{ kind: 'local', path: '/some/path' }, { kind: 'local' }],
    ];
    for (const [ref, expected] of cases) {
      assert.deepEqual(taggableRefOf(ref), expected);
    }
  });
});

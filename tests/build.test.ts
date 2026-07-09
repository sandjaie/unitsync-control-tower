import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { taggableRefOf, buildTargetsForSelection } from '../src/commands/build.js';
import type { SourceRef } from '../src/build/source-ref.js';
import { resolveEnv } from '../src/config/environments.js';
import { captureReporter } from '../src/ui/deploy-view/reporter.js';
import type { AwsClients } from '../src/aws/clients.js';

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

describe('buildTargetsForSelection (frontend routing)', () => {
  it('skips an unprovisioned frontend target (docs on staging) without building or throwing', async () => {
    const env = resolveEnv('staging');
    const sourceRef: SourceRef = { kind: 'local', path: '/some/path' };
    const { reporter, events } = captureReporter();

    const result = await buildTargetsForSelection(
      null as unknown as AwsClients, // unused: no backend targets selected
      env,
      ['docs'],
      sourceRef,
      reporter,
    );

    assert.deepEqual(result.frontends, []);
    const detail = events.find(
      (e) => e.t === 'detail' && e.lines.some((l) => l.includes('not provisioned')),
    );
    assert.ok(detail, 'expected a "not provisioned" detail event for docs on staging');
    assert.ok(!events.some((e) => e.t === 'failed'), 'must not fail/throw for an unprovisioned target');
  });
});

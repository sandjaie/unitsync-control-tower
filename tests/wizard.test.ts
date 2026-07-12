import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSourceRefOptions, toDeployPlan } from '../cli/src/ui/wizard.js';
import type { RefCatalog } from '../backend/src/build/source-ref.js';

/**
 * pickSourceRef is the FIRST prompt in both the build and deploy/migrate
 * interactive flows — new, non-trivial branching logic (unlike the other
 * wizard functions in this file, which are thin passthroughs and have no
 * test coverage in this repo). Its actual @clack/prompts calls can't be
 * mocked here: @clack/prompts' compiled ESM exports have non-configurable
 * property descriptors, so node:test's mock.method throws "Cannot redefine
 * property" on them (verified directly). buildSourceRefOptions is the pure
 * part split out specifically so this logic is testable at all — it builds
 * the exact option list + key->value map pickSourceRef prompts over and
 * then interprets; that's the entirety of pickSourceRef's real branching
 * logic (the prompt call itself is a thin, un-branching @clack/prompts
 * passthrough, same shape as every other function in this file).
 */

const catalog: RefCatalog = {
  developCommits: [
    { sha: 'a'.repeat(40), subject: 'tip commit', relativeDate: '2h ago' },
    { sha: 'b'.repeat(40), subject: 'older commit', relativeDate: '1d ago' },
  ],
  releaseTags: ['v1.4.2', 'v1.4.1'],
  branches: ['feature/foo'],
};

describe('buildSourceRefOptions', () => {
  it('puts the develop TIP first, labeled "develop (tip)"', () => {
    const { options, byValue } = buildSourceRefOptions(catalog, 'v1.4.2', '/local/path');
    const first = options[0];
    assert.equal(first?.label, 'develop (tip)');
    assert.deepEqual(byValue.get(first?.value ?? ''), { kind: 'develop' });
  });

  it('lists remaining develop commits as separate develop-commit options, each keyed by its own sha', () => {
    const { options, byValue } = buildSourceRefOptions(catalog, 'v1.4.2', '/local/path');
    const second = options[1];
    assert.equal(second?.label, 'develop');
    assert.deepEqual(byValue.get(second?.value ?? ''), { kind: 'develop-commit', sha: 'b'.repeat(40) });
  });

  it('lists release tags in the given order, hinting the latest one distinctly', () => {
    const { options, byValue } = buildSourceRefOptions(catalog, 'v1.4.2', '/local/path');
    const releaseOptions = options.filter((o) => o.label.startsWith('v1.4'));
    assert.equal(releaseOptions.length, 2);
    assert.equal(releaseOptions[0]?.label, 'v1.4.2');
    assert.equal(releaseOptions[0]?.hint, 'release · latest');
    assert.equal(releaseOptions[1]?.label, 'v1.4.1');
    assert.equal(releaseOptions[1]?.hint, 'release');
    assert.deepEqual(byValue.get(releaseOptions[0]?.value ?? ''), { kind: 'release', tag: 'v1.4.2' });
    assert.deepEqual(byValue.get(releaseOptions[1]?.value ?? ''), { kind: 'release', tag: 'v1.4.1' });
  });

  it('lists branches, each keyed by its own name', () => {
    const { options, byValue } = buildSourceRefOptions(catalog, 'v1.4.2', '/local/path');
    const branchOption = options.find((o) => o.label === 'feature/foo');
    assert.ok(branchOption);
    assert.deepEqual(byValue.get(branchOption?.value ?? ''), { kind: 'branch', name: 'feature/foo' });
  });

  it('always appends custom and local as the last two options, in that order', () => {
    const { options, byValue } = buildSourceRefOptions(catalog, 'v1.4.2', '/local/path');
    const last2 = options.slice(-2);
    assert.match(last2[0]?.label ?? '', /^custom/);
    assert.deepEqual(byValue.get(last2[0]?.value ?? ''), { kind: 'custom' });
    assert.match(last2[1]?.label ?? '', /^local working copy \(\/local\/path, as-is\)$/);
    assert.deepEqual(byValue.get(last2[1]?.value ?? ''), { kind: 'local' });
  });

  it('every option key is unique, even across develop/release/branch groups', () => {
    const { options } = buildSourceRefOptions(catalog, 'v1.4.2', '/local/path');
    const keys = options.map((o) => o.value);
    assert.equal(new Set(keys).size, keys.length);
  });

  it('with no develop commits at all, no develop options are added but custom/local still appear', () => {
    const empty: RefCatalog = { developCommits: [], releaseTags: [], branches: [] };
    const { options } = buildSourceRefOptions(empty, null, '/local/path');
    assert.equal(options.length, 2);
    assert.match(options[0]?.label ?? '', /^custom/);
    assert.match(options[1]?.label ?? '', /^local working copy/);
  });

  it('with no latest release given, no release option is hinted "latest"', () => {
    const { options } = buildSourceRefOptions(catalog, null, '/local/path');
    const releaseOptions = options.filter((o) => o.label.startsWith('v1.4'));
    assert.equal(releaseOptions.every((o) => o.hint === 'release'), true);
  });
});

describe('toDeployPlan', () => {
  it('maps ticked rows to backend/migrate/frontends', () => {
    assert.deepEqual(toDeployPlan(['migrate', 'cac', 'platform']), {
      runMigrate: true,
      deployBackend: false,
      frontends: ['cac', 'platform'],
    });
    assert.deepEqual(toDeployPlan(['backend']), {
      runMigrate: false,
      deployBackend: true,
      frontends: [],
    });
  });
});

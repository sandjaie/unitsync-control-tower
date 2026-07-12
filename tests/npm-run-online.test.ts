import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runNpmForTest } from '../backend/src/build/frontends.js';

describe('runNpm onLine', () => {
  it('forwards at least one output line from npm -v', async () => {
    const lines: string[] = [];
    // `npm -v` is the cheapest deterministic npm invocation. Assert only that
    // piping captured SOMETHING — the exact line-splitting is already proven by
    // the identical logic in tests/docker-run-online.test.ts (Task 5), so we do
    // not couple this test to npm's exact stdout format.
    await runNpmForTest(['-v'], process.cwd(), process.env, (l) => lines.push(l));
    assert.ok(lines.length >= 1, 'expected at least one captured line from npm -v');
  });
});

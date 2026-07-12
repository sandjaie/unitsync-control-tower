import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runForTest } from '../backend/src/build/docker.js';

describe('docker run onLine', () => {
  it('forwards child stdout lines to onLine', async () => {
    const lines: string[] = [];
    await runForTest('node', ['-e', "process.stdout.write('one\\ntwo\\n')"], {
      cwd: process.cwd(),
      onLine: (l) => lines.push(l),
    });
    assert.deepEqual(lines, ['one', 'two']);
  });

  it('rejects on non-zero exit', async () => {
    await assert.rejects(
      runForTest('node', ['-e', 'process.exit(3)'], { cwd: process.cwd(), onLine: () => {} }),
      /exited 3/,
    );
  });
});

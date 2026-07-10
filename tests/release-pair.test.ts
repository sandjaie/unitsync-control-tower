import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { flywayTagsForBuildVersionsFrom } from '../backend/src/build/release-pair.js';

describe('flywayTagsForBuildVersions', () => {
  it('omits an unreachable commit without losing resolvable versions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-release-pair-'));
    const app = join(root, 'app');
    const clone = join(root, 'app.git');
    const previousHome = process.env.UCT_HOME;
    try {
      mkdirSync(join(app, 'backend/src/db/migrations'), { recursive: true });
      writeFileSync(join(app, 'backend/src/db/migrations/V0001__base.sql'), 'SELECT 1;\n');
      writeFileSync(join(app, 'backend/flyway.conf'), 'locations=filesystem:/flyway/sql\n');
      writeFileSync(join(app, 'backend/flyway.Dockerfile'), 'FROM flyway:12\n');
      execFileSync('git', ['init', '-q'], { cwd: app });
      execFileSync('git', ['-c', 'user.email=t@test', '-c', 'user.name=t', 'add', '.'], { cwd: app });
      execFileSync('git', ['-c', 'user.email=t@test', '-c', 'user.name=t', 'commit', '-qm', 'base'], { cwd: app });
      const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim();
      execFileSync('git', ['clone', '-q', '--bare', app, clone]);
      process.env.UCT_HOME = join(root, 'uct-home');

      const reachable = `1.0.0-develop.g${sha.slice(0, 7)}`;
      const missing = '1.0.0-deleted.gdeadbee';
      const tags = await flywayTagsForBuildVersionsFrom(clone, [missing, reachable]);

      assert.equal(tags.has(missing), false);
      assert.match(tags.get(reachable) ?? '', /^flyway-v0001-[0-9a-f]{8}$/);
    } finally {
      if (previousHome === undefined) delete process.env.UCT_HOME;
      else process.env.UCT_HOME = previousHome;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  managedClonePath,
  worktreePath,
  readAccessToken,
  unitsyncRemoteUrl,
  listRefs,
  resolveRef,
  latestReleaseTag,
  materializeSourceRefFrom,
  sourceRefLabel,
} from '../src/build/source-ref.js';

describe('managedClonePath', () => {
  it('defaults under $HOME/.uct, overridable via UCT_HOME', () => {
    const savedHome = process.env.HOME;
    const savedUctHome = process.env.UCT_HOME;
    try {
      process.env.HOME = '/home/op';
      delete process.env.UCT_HOME;
      assert.equal(managedClonePath(), '/home/op/.uct/unitsync-source.git');

      process.env.UCT_HOME = '/custom/uct';
      assert.equal(managedClonePath(), '/custom/uct/unitsync-source.git');
    } finally {
      if (savedHome !== undefined) process.env.HOME = savedHome; else delete process.env.HOME;
      if (savedUctHome !== undefined) process.env.UCT_HOME = savedUctHome; else delete process.env.UCT_HOME;
    }
  });
});

describe('worktreePath', () => {
  it('is namespaced under the same UCT_HOME by sha', () => {
    process.env.UCT_HOME = '/custom/uct';
    assert.equal(worktreePath('abc1234'), '/custom/uct/worktrees/abc1234');
    delete process.env.UCT_HOME;
  });
});

describe('readAccessToken', () => {
  it('throws a clear, actionable error when UNITSYNC_READ_TOKEN is unset', () => {
    const saved = process.env.UNITSYNC_READ_TOKEN;
    try {
      delete process.env.UNITSYNC_READ_TOKEN;
      assert.throws(() => readAccessToken(), /UNITSYNC_READ_TOKEN/);
    } finally {
      if (saved !== undefined) process.env.UNITSYNC_READ_TOKEN = saved;
    }
  });

  it('returns the token when set', () => {
    process.env.UNITSYNC_READ_TOKEN = 'ghp_test123';
    assert.equal(readAccessToken(), 'ghp_test123');
    delete process.env.UNITSYNC_READ_TOKEN;
  });
});

describe('unitsyncRemoteUrl', () => {
  it('points at the UnitSync GitHub repo', () => {
    assert.equal(unitsyncRemoteUrl(), 'https://github.com/sandjaie/UnitSync.git');
  });
});

describe('latestReleaseTag', () => {
  it('picks the highest semver tag', () => {
    assert.equal(latestReleaseTag(['v1.4.1', 'v1.4.2', 'v1.3.0']), 'v1.4.2');
  });

  it('ignores non-semver tags mixed in', () => {
    assert.equal(latestReleaseTag(['v1.4.2', 'not-a-version', 'staging-snapshot']), 'v1.4.2');
  });

  it('returns null when there are no semver tags', () => {
    assert.equal(latestReleaseTag(['nightly', 'wip']), null);
    assert.equal(latestReleaseTag([]), null);
  });
});

/** Build a small local bare+working repo pair to exercise real git plumbing
 * without any network dependency. */
function fixtureClone(): { clonePath: string; cleanup: () => void } {
  const workDir = mkdtempSync(join(tmpdir(), 'uct-src-work-'));
  const bareDir = mkdtempSync(join(tmpdir(), 'uct-src-bare-'));
  // Strip ambient GIT_* env (e.g. GIT_INDEX_FILE set by pre-commit's own
  // stash-based unstaged-file isolation while ITS hooks run) so this fixture
  // repo's git calls can never be misdirected at the real repo's .git.
  const fixtureEnv = { ...process.env };
  for (const key of Object.keys(fixtureEnv)) {
    if (key.startsWith('GIT_')) delete fixtureEnv[key];
  }
  const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8', env: fixtureEnv });

  git(['init', '-q', '-b', 'develop'], workDir);
  git(['config', 'user.email', 'test@example.com'], workDir);
  git(['config', 'user.name', 'Test'], workDir);
  git(['commit', '--allow-empty', '-q', '-m', 'first commit'], workDir);
  git(['commit', '--allow-empty', '-q', '-m', 'second commit'], workDir);
  git(['tag', 'v1.0.0'], workDir);
  git(['commit', '--allow-empty', '-q', '-m', 'third commit'], workDir);
  git(['tag', 'v1.1.0'], workDir);
  git(['branch', 'feature/foo'], workDir);

  git(['clone', '--bare', workDir, bareDir], workDir);

  return {
    clonePath: bareDir,
    cleanup: () => {
      rmSync(workDir, { recursive: true, force: true });
      rmSync(bareDir, { recursive: true, force: true });
    },
  };
}

describe('listRefs', () => {
  it('lists develop commits (newest first), release tags (newest first), and branches', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      const catalog = await listRefs(clonePath, { developLimit: 5, releaseLimit: 5 });
      assert.equal(catalog.developCommits.length, 3);
      assert.equal(catalog.developCommits[0]?.subject, 'third commit');
      assert.deepEqual(catalog.releaseTags, ['v1.1.0', 'v1.0.0']);
      assert.deepEqual(catalog.branches, ['feature/foo']);
    } finally {
      cleanup();
    }
  });

  it('respects developLimit/releaseLimit', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      const catalog = await listRefs(clonePath, { developLimit: 2, releaseLimit: 1 });
      assert.equal(catalog.developCommits.length, 2);
      assert.equal(catalog.releaseTags.length, 1);
    } finally {
      cleanup();
    }
  });
});

describe('resolveRef', () => {
  it('resolves a tag, a branch, and develop (HEAD) to full shas', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      const devSha = await resolveRef(clonePath, 'develop');
      const tagSha = await resolveRef(clonePath, 'v1.0.0');
      const branchSha = await resolveRef(clonePath, 'feature/foo');
      assert.match(devSha, /^[0-9a-f]{40}$/);
      assert.match(tagSha, /^[0-9a-f]{40}$/);
      assert.equal(branchSha, devSha); // feature/foo was branched off tip
    } finally {
      cleanup();
    }
  });

  it('throws a clear error listing available tags when the ref is not found', async () => {
    const { clonePath, cleanup } = fixtureClone();
    try {
      await assert.rejects(
        () => resolveRef(clonePath, 'v9.9.9'),
        (e: Error) => e.message.includes('v9.9.9') && e.message.includes('v1.1.0'),
      );
    } finally {
      cleanup();
    }
  });
});

describe('materializeSourceRefFrom', () => {
  it('returns the local path unchanged for kind "local", with no clone/fetch', async () => {
    const dir = await materializeSourceRefFrom('/unused/clone/path', { kind: 'local', path: '/some/local/path' });
    assert.equal(dir, '/some/local/path');
  });

  it('creates and reuses a worktree for a non-local ref', async () => {
    const { clonePath, cleanup } = fixtureClone();
    const savedUctHome = process.env.UCT_HOME;
    const uctHomeDir = mkdtempSync(join(tmpdir(), 'uct-home-'));
    process.env.UCT_HOME = uctHomeDir;
    try {
      const sha = await resolveRef(clonePath, 'v1.0.0');
      const ref = { kind: 'release', tag: 'v1.0.0', sha, label: 'v1.0.0' } as const;

      const dir1 = await materializeSourceRefFrom(clonePath, ref);
      assert.equal(existsSync(join(dir1, '.git')), true);

      const dir2 = await materializeSourceRefFrom(clonePath, ref);
      assert.equal(dir2, dir1); // reused, not recreated
    } finally {
      cleanup();
      rmSync(uctHomeDir, { recursive: true, force: true });
      if (savedUctHome !== undefined) process.env.UCT_HOME = savedUctHome; else delete process.env.UCT_HOME;
    }
  });
});

describe('sourceRefLabel', () => {
  it('uses the label field for every kind except local', () => {
    assert.equal(sourceRefLabel({ kind: 'develop', sha: 'a'.repeat(40), label: 'develop (tip)' }), 'develop (tip)');
    assert.equal(sourceRefLabel({ kind: 'local', path: '/x/y' }), 'local:/x/y');
  });
});

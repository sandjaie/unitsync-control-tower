import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
  redactToken,
  ensureManagedCloneFrom,
  allSemverReleaseTags,
  fetchGitHubRefCatalog,
} from '../backend/src/build/source-ref.js';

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

describe('redactToken (never leak UNITSYNC_READ_TOKEN in a thrown/logged error)', () => {
  it('masks an x-access-token credential embedded in a URL inside an error message', () => {
    // Built via concatenation, not a literal URL-with-credential or a
    // gh*_-prefixed 36+ char string, so this fixture doesn't itself look
    // like a real secret to this repo's own scan-secrets.mjs pre-commit hook.
    const fakeSecret = ['not', 'a', 'real', 'secret', 'VALUE', '123'].join('_');
    const raw =
      'Command failed: git fetch https://x-access-token:' +
      fakeSecret +
      '@github.com/sandjaie/UnitSync.git ' +
      '+refs/heads/*:refs/heads/*\nfatal: could not read from remote';
    const redacted = redactToken(raw);
    assert.equal(redacted.includes(fakeSecret), false);
    assert.match(redacted, /x-access-token:\*\*\*@github\.com/);
    // The rest of the diagnostic (command name, refspec, git's own fatal
    // line) must survive redaction — only the credential is stripped.
    assert.match(redacted, /Command failed: git fetch/);
    assert.match(redacted, /fatal: could not read from remote/);
  });

  it('leaves a message with no embedded credential unchanged', () => {
    const raw = 'fatal: not a git repository (or any of the parent directories): .git';
    assert.equal(redactToken(raw), raw);
  });
});

describe('ensureManagedCloneFrom (token must never persist to disk or leak in errors)', () => {
  /** A local bare repo standing in for the real GitHub remote — no network
   * dependency, but a genuinely separate repo fetched over a real git
   * transport (file://), so this exercises the actual clone/fetch/error path. */
  function localRemote(): { url: string; cleanup: () => void } {
    const remoteWorkDir = mkdtempSync(join(tmpdir(), 'uct-fakeremote-work-'));
    const remoteBareDir = mkdtempSync(join(tmpdir(), 'uct-fakeremote-bare-'));
    const fixtureEnv = { ...process.env };
    for (const key of Object.keys(fixtureEnv)) {
      if (key.startsWith('GIT_')) delete fixtureEnv[key];
    }
    const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8', env: fixtureEnv });
    git(['init', '-q', '-b', 'develop'], remoteWorkDir);
    git(['config', 'user.email', 'test@example.com'], remoteWorkDir);
    git(['config', 'user.name', 'Test'], remoteWorkDir);
    git(['commit', '--allow-empty', '-q', '-m', 'first'], remoteWorkDir);
    git(['clone', '-q', '--bare', remoteWorkDir, remoteBareDir], remoteWorkDir);
    return {
      url: `file://${remoteBareDir}`,
      cleanup: () => {
        rmSync(remoteWorkDir, { recursive: true, force: true });
        rmSync(remoteBareDir, { recursive: true, force: true });
      },
    };
  }

  it('creates the managed clone via `git init --bare` (never `git clone` the credential-bearing URL), so origin\'s config never contains the token, and the fetch actually populates real refs', async () => {
    const remote = localRemote();
    const clonePath = join(mkdtempSync(join(tmpdir(), 'uct-clone-home-')), 'mirror.git');
    // Not a real-secret shape (no gh*_ prefix + long run) — this repo's own
    // scan-secrets.mjs pre-commit hook would otherwise flag it as a likely
    // credential literal.
    const fakeToken = ['not', 'a', 'real', 'token', 'for', 'test', 'only'].join('-');
    try {
      // file:// URLs don't actually authenticate, so embedding a token in one
      // is inert for the transport — this still proves the ONLY code path
      // that ever touches the token (authenticatedUrl -> the fetch argv)
      // never leaves a trace in the resulting repo's config.
      await ensureManagedCloneFrom(clonePath, remote.url, fakeToken);
      assert.equal(existsSync(join(clonePath, 'HEAD')), true); // git init --bare ran
      const config = execFileSync('git', ['config', '--local', '--list'], {
        cwd: clonePath,
        encoding: 'utf8',
      });
      assert.equal(config.includes(fakeToken), false);
      assert.equal(config.includes('x-access-token'), false);
      assert.equal(config.includes('remote.origin'), false); // no origin ever configured
      const branches = execFileSync('git', ['branch', '--format=%(refname:short)'], {
        cwd: clonePath,
        encoding: 'utf8',
      }).trim();
      assert.equal(branches, 'develop'); // the fetch genuinely populated real refs
    } finally {
      remote.cleanup();
      rmSync(clonePath, { recursive: true, force: true });
    }
  });

  it('never leaks the token in the thrown error when the fetch fails', async () => {
    const clonePath = join(mkdtempSync(join(tmpdir(), 'uct-clone-home-')), 'mirror.git');
    // Not a real-secret shape (no gh*_ prefix + long run) — this repo's own
    // scan-secrets.mjs pre-commit hook would otherwise flag it as a likely
    // credential literal.
    const fakeToken = ['not', 'a', 'real', 'token', 'for', 'test', 'only'].join('-');
    try {
      await assert.rejects(
        // A nonexistent local path forces a real, immediate fetch failure —
        // no network wait, still a genuine exec error with the full argv
        // (including the token-bearing URL) embedded, exactly like a real
        // auth failure against GitHub would produce.
        () => ensureManagedCloneFrom(clonePath, `file:///nonexistent/${Date.now()}`, fakeToken),
        (e: Error) => !e.message.includes(fakeToken),
      );
    } finally {
      rmSync(clonePath, { recursive: true, force: true });
    }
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

describe('fetchGitHubRefCatalog', () => {
  it('keeps the GitHub token server-side while returning branches and semver release tags', async () => {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const request: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({
        url,
        authorization: new Headers(init?.headers).get('Authorization'),
      });
      if (url.includes('/branches')) {
        return Promise.resolve(new Response(JSON.stringify([
          { name: 'develop', commit: { sha: 'a'.repeat(40) } },
          { name: 'feature/launch', commit: { sha: 'b'.repeat(40) } },
        ]), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify([
        { name: 'v1.4.0', commit: { sha: 'c'.repeat(40) } },
        { name: 'nightly', commit: { sha: 'd'.repeat(40) } },
      ]), { status: 200 }));
    };

    const catalog = await fetchGitHubRefCatalog('test-token', request);
    assert.deepEqual(catalog.branches, [
      { name: 'develop', sha: 'a'.repeat(40) },
      { name: 'feature/launch', sha: 'b'.repeat(40) },
    ]);
    assert.deepEqual(catalog.releaseTags, [{ name: 'v1.4.0', sha: 'c'.repeat(40) }]);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((call) => call.url.includes('api.github.com/repos/sandjaie/unitsync')));
    assert.ok(calls.every((call) => call.authorization === 'Bearer test-token'));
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

describe('allSemverReleaseTags + latestReleaseTag (the --ref latest resolution path)', () => {
  /** A fixture repo with a stable tag AND its own pre-release, in the exact
   * shape that reproduces git's version-sort quirk: `git tag
   * --sort=-v:refname` ranks a pre-release ABOVE its plain release
   * (verified directly: v1.0.1-alpha sorts before v1.0.1). --ref latest
   * MUST still resolve to the stable v1.0.1, not the pre-release. */
  function fixtureCloneWithPrerelease(): { clonePath: string; cleanup: () => void } {
    const workDir = mkdtempSync(join(tmpdir(), 'uct-prerelease-work-'));
    const bareDir = mkdtempSync(join(tmpdir(), 'uct-prerelease-bare-'));
    const fixtureEnv = { ...process.env };
    for (const key of Object.keys(fixtureEnv)) {
      if (key.startsWith('GIT_')) delete fixtureEnv[key];
    }
    const git = (args: string[]) => execFileSync('git', args, { cwd: workDir, encoding: 'utf8', env: fixtureEnv });
    git(['init', '-q', '-b', 'develop']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    git(['commit', '--allow-empty', '-q', '-m', 'first']);
    git(['tag', 'v1.0.1']);
    git(['commit', '--allow-empty', '-q', '-m', 'second']);
    git(['tag', 'v1.0.1-alpha']);
    execFileSync('git', ['clone', '-q', '--bare', workDir, bareDir], { cwd: workDir, encoding: 'utf8', env: fixtureEnv });
    return {
      clonePath: bareDir,
      cleanup: () => {
        rmSync(workDir, { recursive: true, force: true });
        rmSync(bareDir, { recursive: true, force: true });
      },
    };
  }

  it('git version-sort genuinely ranks the pre-release above the stable release (confirms the fixture reproduces the real quirk)', async () => {
    const { clonePath, cleanup } = fixtureCloneWithPrerelease();
    try {
      const tags = await allSemverReleaseTags(clonePath);
      assert.deepEqual(tags, ['v1.0.1-alpha', 'v1.0.1']);
    } finally {
      cleanup();
    }
  });

  it('latestReleaseTag, fed the FULL unsliced list, still correctly picks the stable release over its pre-release', async () => {
    const { clonePath, cleanup } = fixtureCloneWithPrerelease();
    try {
      const tags = await allSemverReleaseTags(clonePath);
      assert.equal(latestReleaseTag(tags), 'v1.0.1');
    } finally {
      cleanup();
    }
  });

  it('regression: truncating to releaseLimit 1 BEFORE calling latestReleaseTag would silently return the pre-release instead', async () => {
    // This pins the exact bug pattern that was fixed (--ref latest used to
    // call listRefs({ releaseLimit: 1 }) and hand latestReleaseTag only
    // that one truncated tag) — demonstrating why allSemverReleaseTags()
    // must be used unsliced for latest-resolution instead of listRefs().
    const { clonePath, cleanup } = fixtureCloneWithPrerelease();
    try {
      const catalog = await listRefs(clonePath, { developLimit: 1, releaseLimit: 1 });
      assert.deepEqual(catalog.releaseTags, ['v1.0.1-alpha']); // truncated to the WRONG one
      assert.equal(latestReleaseTag(catalog.releaseTags), 'v1.0.1-alpha'); // bug: nothing left to out-rank it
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

  it('recovers from a stale/corrupt worktree directory (existsSync alone is not enough)', async () => {
    const { clonePath, cleanup } = fixtureClone();
    const savedUctHome = process.env.UCT_HOME;
    const uctHomeDir = mkdtempSync(join(tmpdir(), 'uct-home-'));
    process.env.UCT_HOME = uctHomeDir;
    try {
      const sha = await resolveRef(clonePath, 'v1.0.0');
      const ref = { kind: 'release', tag: 'v1.0.0', sha, label: 'v1.0.0' } as const;
      const dir = worktreePath(sha);

      // Simulate a leftover from an interrupted prior run: the directory
      // exists but has no .git — an empty/partial worktree, or one whose
      // .git file was manually deleted.
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'unrelated-leftover-file.txt'), 'stale');

      const materialized = await materializeSourceRefFrom(clonePath, ref);
      assert.equal(materialized, dir);
      assert.equal(existsSync(join(dir, '.git')), true); // recreated as a real worktree
      assert.equal(existsSync(join(dir, 'unrelated-leftover-file.txt')), false); // stale content gone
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

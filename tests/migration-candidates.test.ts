import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanCandidateMigrations } from '../backend/src/commands/migration-safety.js';
import { testEnv, fakeClients } from './fixtures.js';

const env = testEnv();
const MIGRATION_DIR = 'backend/src/db/migrations';

function git(root: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@test', '-c', 'user.name=t', ...args], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
}

/**
 * The candidate set is THE safety property of the preflight: it must contain
 * everything the Docker build would bake that the live image does not have —
 * commits since live, uncommitted working-tree edits, untracked files, even
 * gitignored and renamed migrations.
 */
describe('scanCandidateMigrations candidate selection (temp git repo)', () => {
  let root: string;
  let liveSha: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'uct-appreo-'));
    mkdirSync(join(root, MIGRATION_DIR), { recursive: true });
    // App-repo identity markers (assertAppRepo runs inside the scan).
    writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
    writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');

    git(root, ['init', '-q']);
    writeFileSync(join(root, MIGRATION_DIR, 'V0001__base.sql'), 'CREATE TABLE a (id int);\n');
    git(root, ['add', '.']);
    git(root, ['commit', '-q', '-m', 'live state']);
    liveSha = git(root, ['rev-parse', 'HEAD']);

    // 1. Committed after the live image was built.
    writeFileSync(join(root, MIGRATION_DIR, 'V0002__committed.sql'), 'SELECT 1;\n');
    git(root, ['add', '.']);
    git(root, ['commit', '-q', '-m', 'post-live commit']);

    // 2. Renamed-and-modified (git rename detection would classify this R;
    //    --no-renames must surface it as an added file).
    git(root, ['mv', `${MIGRATION_DIR}/V0001__base.sql`, `${MIGRATION_DIR}/V0005__renamed.sql`]);
    appendFileSync(join(root, MIGRATION_DIR, 'V0005__renamed.sql'), 'SELECT 2;\n');
    git(root, ['add', '.']);
    git(root, ['commit', '-q', '-m', 'rename migration']);

    // 3. Tracked working-tree edit, NOT committed.
    appendFileSync(join(root, MIGRATION_DIR, 'V0002__committed.sql'), 'SELECT 3;\n');

    // 4. Untracked new migration.
    writeFileSync(join(root, MIGRATION_DIR, 'V0003__untracked.sql'), 'SELECT 4;\n');

    // 5. GITIGNORED migration — still baked into the image by the build.
    writeFileSync(join(root, '.gitignore'), `${MIGRATION_DIR}/V0004__ignored.sql\n`);
    writeFileSync(join(root, MIGRATION_DIR, 'V0004__ignored.sql'), 'SELECT 5;\n');

    // Non-migration noise that must NOT enter the candidate set.
    writeFileSync(join(root, MIGRATION_DIR, 'notes.txt'), 'not sql\n');
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function awsHandlersForLive(sha: string) {
    const digest = `sha256:${'d'.repeat(64)}`;
    return {
      DescribeServicesCommand: {
        services: [{ taskDefinition: 'arn:aws:ecs:x:1:task-definition/backend-family:7' }],
      },
      DescribeTaskDefinitionCommand: {
        taskDefinition: {
          containerDefinitions: [
            { name: 'backend-api', image: `${env.ecr.registry}/${env.ecr.backendRepo}@${digest}` },
          ],
        },
      },
      DescribeImagesCommand: {
        // Mirrors the real writer's exact tag shape (uniqueTagSuffix(): a
        // 17-digit timestamp, the pid, and a hex nonce) rather than an
        // invented 2-segment shape that never existed in real ECR — the
        // end-anchored DEPLOY_TAG regex requires all three suffix segments.
        imageDetails: [{ imageTags: [`develop-${sha.slice(0, 7)}-20260703120000-4242-a1b2c3`] }],
      },
    };
  }

  // Live image referenced by TAG (…:develop-<sha>) rather than digest — the
  // real staging shape. No DescribeImages round-trip is needed: the sha is
  // already in the tag.
  function awsHandlersForLiveTag(sha: string, tag = `develop-${sha.slice(0, 7)}`) {
    return {
      DescribeServicesCommand: {
        services: [{ taskDefinition: 'arn:aws:ecs:x:1:task-definition/backend-family:7' }],
      },
      DescribeTaskDefinitionCommand: {
        taskDefinition: {
          containerDefinitions: [
            { name: 'backend-api', image: `${env.ecr.registry}/${env.ecr.backendRepo}:${tag}` },
          ],
        },
      },
    };
  }

  it('includes commits since live, working-tree edits, untracked, gitignored, and renamed migrations', async () => {
    const { clients } = fakeClients(awsHandlersForLive(liveSha));
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    const names = result.scannedFiles.map((f) => f.split('/').pop());
    assert.deepEqual(names, [
      'V0002__committed.sql',
      'V0003__untracked.sql',
      'V0004__ignored.sql',
      'V0005__renamed.sql',
    ]);
    assert.match(result.basis, /working tree \+ untracked included/);
  });

  it('scopes to changed-since files when the live image is TAG-referenced (develop-<sha>)', async () => {
    const { clients } = fakeClients(awsHandlersForLiveTag(liveSha));
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    const names = result.scannedFiles.map((f) => f.split('/').pop());
    assert.deepEqual(names, [
      'V0002__committed.sql',
      'V0003__untracked.sql',
      'V0004__ignored.sql',
      'V0005__renamed.sql',
    ]);
    assert.match(result.basis, /tag sha/);
    assert.match(result.basis, /working tree \+ untracked included/);
  });

  it('falls back to scan-all when the tag sha is not a real commit in this checkout', async () => {
    // A recovered-but-unresolvable sha must NOT be trusted as a diff base.
    // `develop-deadbee` IS a recoverable bare tag (deadbee is 7 hex chars), so
    // shaFromImageRefTag returns it and the ONLY route to fallback is
    // tryResolveCommit rejecting it — this pins that git-validation gate.
    const { clients } = fakeClients(awsHandlersForLiveTag('deadbee', 'develop-deadbee'));
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    const names = result.scannedFiles.map((f) => f.split('/').pop());
    assert.deepEqual(names, [
      'V0002__committed.sql',
      'V0003__untracked.sql',
      'V0004__ignored.sql',
      'V0005__renamed.sql',
    ]);
    assert.match(result.basis, /ALL .* migration file\(s\) as fallback/);
    // NOT the scoped "changed since … tag sha" basis — proves it did not trust
    // the unresolved sha as a diff base.
    assert.doesNotMatch(result.basis, /changed since .* tag sha/);
  });

  it('falls back to scan-all for an ambiguous slugged tag (release-/ref-)', async () => {
    const { clients } = fakeClients(
      awsHandlersForLiveTag(liveSha, `release-v1-4-2-${liveSha.slice(0, 7)}`),
    );
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    assert.match(result.basis, /ALL .* migration file\(s\) as fallback/);
  });

  it('falls back to scanning ALL migration files when the live basis cannot be derived', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: () => {
        throw new Error('DescribeServices unavailable');
      },
    });
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    const names = result.scannedFiles.map((f) => f.split('/').pop());
    // Every V####__*.sql in the directory, regardless of git state.
    assert.deepEqual(names, [
      'V0002__committed.sql',
      'V0003__untracked.sql',
      'V0004__ignored.sql',
      'V0005__renamed.sql',
    ]);
    assert.match(result.basis, /ALL .* migration file\(s\) as fallback/);
  });

  it('refuses to scan a directory that is not the app repo', async () => {
    const notRepo = mkdtempSync(join(tmpdir(), 'uct-notrepo-'));
    try {
      const { clients } = fakeClients({});
      await assert.rejects(
        scanCandidateMigrations(clients, env, { kind: 'local', path: notRepo }),
        /does not look like the UnitSync app repo/,
      );
    } finally {
      rmSync(notRepo, { recursive: true, force: true });
    }
  });
});

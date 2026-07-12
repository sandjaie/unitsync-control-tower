import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, type ParsedArgs } from '../cli/src/cli/args.js';
import { runAction, rejectsInteractiveDryRun, requiresAccount } from '../cli/src/index.js';
import { buildBackendImages } from '../backend/src/commands/build.js';
import { captureReporter } from '../cli/src/ui/deploy-view/reporter.js';
import { pruneCandidates } from '../backend/src/aws/ecs.js';
import { deployDryRun, rollbackDryRun, pruneDryRun } from '../cli/src/commands/dry-run.js';
import { showStatus, fetchStatusSnapshot } from '../cli/src/commands/status.js';
import { runDoctor } from '../cli/src/commands/doctor.js';
import type { smoke } from '../backend/src/aws/health.js';
import { testEnv, fakeClients, muteStdoutForFile } from './fixtures.js';

muteStdoutForFile(); // clack note ANSI vs runner IPC (UCT-12)

const env = testEnv();
const FAMILY = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family';
const IDENTITY_FIXTURE = fileURLToPath(new URL('./fixtures/deployment-identity.mjs', import.meta.url));

const smokeGreen: typeof smoke = () =>
  Promise.resolve({
    ok: true,
    results: [
      { path: 'healthz', url: 'u', status: 200, ok: true },
      { path: 'readyz', url: 'u', status: 200, ok: true },
    ],
  });

function captureStdout(fn: () => Promise<void>): Promise<string> {
  const written: string[] = [];
  const realWrite = process.stdout.write.bind(process.stdout);
  // Mirror the file-level filter: capture STRING chunks only; Buffer chunks
  // (the runner's protocol frames) pass through untouched.
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk === 'string') {
      written.push(chunk);
      return true;
    }
    return realWrite(chunk as never, ...(rest as never[]));
  });
  return fn()
    .then(() => written.join(''))
    .finally(() => {
      process.stdout.write = realWrite;
    });
}

describe('new CLI flags', () => {
  it('parses --version, --json, and --dry-run', () => {
    const parsed = parseArgs(['node', 'uct', 'status', '--json', '--dry-run', '-V']);
    assert.equal(parsed.version, true);
    assert.equal(parsed.json, true);
    assert.equal(parsed.dryRun, true);
  });

  it('defaults the new flags to false', () => {
    const parsed = parseArgs(['node', 'uct', 'status']);
    assert.deepEqual(
      [parsed.version, parsed.json, parsed.dryRun],
      [false, false, false],
    );
  });
});

describe('rejectsInteractiveDryRun', () => {
  // The Ink shell has no dry-run screens and its deploy path never consults
  // opts.dryRun, so `uct --dry-run` with no subcommand must be rejected rather
  // than silently doing a real deploy. This guards that fail-closed behavior
  // against regression (the guard lives in the otherwise-untested main()).
  it('rejects --dry-run with no subcommand (interactive)', () => {
    assert.equal(rejectsInteractiveDryRun(parseArgs(['node', 'uct', '--dry-run'])), true);
  });

  it('does NOT reject --dry-run WITH a subcommand (command mode handles it)', () => {
    assert.equal(rejectsInteractiveDryRun(parseArgs(['node', 'uct', 'deploy', '--dry-run'])), false);
  });

  it('does NOT reject a plain interactive launch (no --dry-run)', () => {
    assert.equal(rejectsInteractiveDryRun(parseArgs(['node', 'uct'])), false);
  });
});

describe('uct --version', () => {
  it('prints the package.json version and exits cleanly', () => {
    const out = execFileSync(
      process.execPath,
      ['--import', 'tsx', 'cli/src/index.ts', '--version'],
      { encoding: 'utf8', timeout: 15_000 }, // a routing regression falls into the interactive menu — fail, don't hang
    ).trim();
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    assert.equal(out, pkg.version);
  });
});

describe('pruneCandidates (dry-run preview)', () => {
  it('previews deregistrations with live protection and mutates nothing', async () => {
    const arns = [`${FAMILY}:45`, `${FAMILY}:44`, `${FAMILY}:43`, `${FAMILY}:42`, `${FAMILY}:41`];
    const liveOld = `${FAMILY}:41`;
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: liveOld }] },
      ListTaskDefinitionsCommand: { taskDefinitionArns: arns },
    });

    const preview = await pruneCandidates(clients, env, 2);

    const backend = preview.find((c) => c.family === env.ecs.backendTaskFamily);
    assert.deepEqual(backend?.wouldDeregister, [`${FAMILY}:43`, `${FAMILY}:42`]);
    assert.equal(backend?.kept.includes(liveOld), true);
    assert.equal(calls.some((c) => c.name === 'DeregisterTaskDefinitionCommand'), false);
  });
});

describe('--dry-run previews issue no mutating calls', () => {
  // Allowlist, not denylist: a FUTURE mutating command name is rejected by
  // default instead of failing open. (fakeClients also rejects any unscripted
  // command, so unknown calls fail closed twice over.)
  const READ_ONLY = [
    'DescribeServicesCommand',
    'DescribeTaskDefinitionCommand',
    'DescribeTasksCommand',
    'ListTaskDefinitionsCommand',
    'DescribeImagesCommand',
  ];

  it('rollbackDryRun reads and reports only', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: `${FAMILY}:42` }] },
      ListTaskDefinitionsCommand: { taskDefinitionArns: [`${FAMILY}:42`, `${FAMILY}:41`] },
    });
    await rollbackDryRun(clients, env);
    assert.equal(calls.every((c) => READ_ONLY.includes(c.name)), true, JSON.stringify(calls.map((c) => c.name)));
  });

  it('pruneDryRun reads and reports only', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: `${FAMILY}:42` }] },
      ListTaskDefinitionsCommand: { taskDefinitionArns: [`${FAMILY}:42`, `${FAMILY}:41`] },
    });
    await pruneDryRun(clients, env, 2);
    assert.equal(calls.every((c) => READ_ONLY.includes(c.name)), true, JSON.stringify(calls.map((c) => c.name)));
  });

  it('deployDryRun previews from a real repo without building or mutating', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-dryrun-'));
    try {
      mkdirSync(join(root, 'backend'), { recursive: true });
      writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
      writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync(
        'git',
        ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'],
        { cwd: root },
      );

      const { clients, calls } = fakeClients({
        DescribeServicesCommand: {
          services: [
            {
              taskDefinition: `${FAMILY}:42`,
              deployments: [
                { status: 'PRIMARY', rolloutState: 'COMPLETED', taskDefinition: `${FAMILY}:42` },
              ],
            },
          ],
        },
      });
      await deployDryRun(clients, env, { kind: 'local', path: root }, { deployBackend: true, runMigrate: false });
      assert.equal(calls.every((c) => READ_ONLY.includes(c.name)), true, JSON.stringify(calls.map((c) => c.name)));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('deployDryRun previews a frontends-only plan (provisioned build/sync/invalidate, unprovisioned skipped)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-fedry-'));
    try {
      mkdirSync(join(root, 'backend'), { recursive: true });
      writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
      writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'], {
        cwd: root,
      });

      const feEnv = {
        ...testEnv(),
        frontends: {
          deployEnabled: true,
          apps: {
            cac: {
              buildDir: 'community-admin',
              outputDir: 'dist',
              bucket: 'cac-bucket',
              distributionId: 'ECACDIST',
              viteEnv: {},
            },
          },
        },
      };
      const { clients, calls } = fakeClients({
        DescribeServicesCommand: {
          services: [
            {
              taskDefinition: `${FAMILY}:42`,
              deployments: [
                { status: 'PRIMARY', rolloutState: 'COMPLETED', taskDefinition: `${FAMILY}:42` },
              ],
            },
          ],
        },
      });
      const out = await captureStdout(() =>
        deployDryRun(
          clients,
          feEnv,
          { kind: 'local', path: root },
          { deployBackend: false, runMigrate: false, frontends: ['cac', 'platform'] },
        ),
      );
      // Provisioned app previews the artifact → sync → invalidate line.
      assert.match(out, /would deploy cac from a published artifact → sync s3:\/\/cac-bucket → invalidate ECACDIST/);
      // Unprovisioned platform (absent from feEnv.frontends.apps) is reported as SKIP, not silently dropped.
      assert.match(out, /would SKIP platform \(not provisioned\)/);
      // Still read-only — no mutating AWS call slips in.
      assert.equal(calls.every((c) => READ_ONLY.includes(c.name)), true, JSON.stringify(calls.map((c) => c.name)));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('--json output', () => {
  it('status --json emits the typed snapshot as one JSON object', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            taskDefinition: `${FAMILY}:42`,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: {
        DBInstances: [{ DBInstanceStatus: 'available', Endpoint: { Address: 'db.internal' } }],
      },
    });
    const out = await captureStdout(() =>
      showStatus(clients, env, true, { smokeFn: smokeGreen }),
    );
    const parsed = JSON.parse(out) as {
      env: string;
      service: { rollout: string; circuitBreakerEnabled: boolean };
      rds: { status: string };
      health: { ok: boolean };
    };
    assert.equal(parsed.env, 'staging');
    assert.equal(parsed.service.rollout, 'COMPLETED');
    assert.equal(parsed.service.circuitBreakerEnabled, true);
    assert.equal(parsed.rds.status, 'available');
    assert.equal(parsed.health.ok, true);
  });

  it('status --json surfaces the live image tag + sha when the live task-def resolves', async () => {
    const sha = 'a1b2c3d4e5f60708090a0b0c0d0e0f1011121314';
    const { clients } = fakeClients({
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            taskDefinition: `${FAMILY}:42`,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: {
        DBInstances: [{ DBInstanceStatus: 'available', Endpoint: { Address: 'db.internal' } }],
      },
      DescribeTaskDefinitionCommand: {
        taskDefinition: {
          containerDefinitions: [
            { name: 'backend-api', image: `${env.ecr.registry}/${env.ecr.backendRepo}@sha256:${'d'.repeat(64)}` },
          ],
        },
      },
      DescribeImagesCommand: {
        imageDetails: [{ imageTags: [`release-v1-4-2-${sha.slice(0, 7)}-20260704120000-4242-a1b2c3`, '1.4.2'] }],
      },
    });
    const out = await captureStdout(() => showStatus(clients, env, true, { smokeFn: smokeGreen }));
    const parsed = JSON.parse(out) as { image: { tag: string; sha: string; ref: string; digest: string } | null };
    assert.ok(parsed.image);
    assert.equal(parsed.image?.sha, sha.slice(0, 7));
    assert.equal(parsed.image?.tag, '1.4.2');
    assert.equal(parsed.image?.ref, `${env.ecr.registry}/${env.ecr.backendRepo}@sha256:${'d'.repeat(64)}`);
    assert.equal(parsed.image?.digest, `sha256:${'d'.repeat(64)}`);
  });

  it('status --json preserves an ECR tag outside the canonical version formats', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: {
        services: [{ taskDefinition: `${FAMILY}:42` }],
      },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: { DBInstances: [{ DBInstanceStatus: 'available' }] },
      DescribeTaskDefinitionCommand: {
        taskDefinition: {
          containerDefinitions: [
            { name: 'backend-api', image: `${env.ecr.registry}/${env.ecr.backendRepo}@sha256:${'e'.repeat(64)}` },
          ],
        },
      },
      DescribeImagesCommand: { imageDetails: [{ imageTags: ['staging-current'] }] },
    });
    const out = await captureStdout(() => showStatus(clients, env, true, { smokeFn: smokeGreen }));
    const parsed = JSON.parse(out) as { image: { tag: string | null } | null };
    assert.equal(parsed.image?.tag, 'staging-current');
  });

  it('status --json retains a task-definition image that has no digest', async () => {
    const image = `${env.ecr.registry}/${env.ecr.backendRepo}:staging-current`;
    const { clients } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: `${FAMILY}:42` }] },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: { DBInstances: [{ DBInstanceStatus: 'available' }] },
      DescribeTaskDefinitionCommand: {
        taskDefinition: { containerDefinitions: [{ name: 'backend-api', image }] },
      },
    });
    const out = await captureStdout(() => showStatus(clients, env, true, { smokeFn: smokeGreen }));
    const parsed = JSON.parse(out) as {
      image: { ref: string; digest: string | null; tag: string | null; sha: string | null } | null;
    };
    assert.deepEqual(parsed.image, { ref: image, digest: null, tag: null, sha: null });
  });

  it('status --json retains the immutable image ref when ECR tag lookup fails', async () => {
    const digest = `sha256:${'f'.repeat(64)}`;
    const image = `${env.ecr.registry}/${env.ecr.backendRepo}@${digest}`;
    const { clients } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: `${FAMILY}:42` }] },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: { DBInstances: [{ DBInstanceStatus: 'available' }] },
      DescribeTaskDefinitionCommand: {
        taskDefinition: { containerDefinitions: [{ name: 'backend-api', image }] },
      },
      DescribeImagesCommand: () => {
        throw new Error('ECR unavailable');
      },
    });
    const out = await captureStdout(() => showStatus(clients, env, true, { smokeFn: smokeGreen }));
    const parsed = JSON.parse(out) as {
      image: { ref: string; digest: string | null; tag: string | null; sha: string | null } | null;
    };
    assert.deepEqual(parsed.image, { ref: image, digest, tag: null, sha: null });
  });

  it('status --json falls back to image: null when the live task-definition image lookup fails', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            taskDefinition: `${FAMILY}:42`,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: {
        DBInstances: [{ DBInstanceStatus: 'available', Endpoint: { Address: 'db.internal' } }],
      },
      DescribeTaskDefinitionCommand: () => {
        throw new Error('unavailable');
      },
    });
    const out = await captureStdout(() => showStatus(clients, env, true, { smokeFn: smokeGreen }));
    const parsed = JSON.parse(out) as { image: unknown };
    assert.equal(parsed.image, null);
  });

  it('fetchStatusSnapshot returns the same typed data showStatus renders, plus fetchedAt', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            taskDefinition: `${FAMILY}:42`,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: {
        DBInstances: [{ DBInstanceStatus: 'available', Endpoint: { Address: 'db.internal' } }],
      },
    });
    const snap = await fetchStatusSnapshot(clients, env, { smokeFn: smokeGreen });
    assert.equal(snap.service.rollout, 'COMPLETED');
    assert.equal(snap.service.running, 2);
    assert.equal(snap.rds.status, 'available');
    assert.equal(snap.health.ok, true);
    assert.equal(snap.image, null); // no task-def/ECR handlers -> best-effort null
    assert.match(snap.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  });

  it('doctor --json emits ok + per-check results', async () => {
    const token = Buffer.from('AWS:pw', 'utf8').toString('base64');
    const { clients } = fakeClients({
      GetCallerIdentityCommand: { Account: env.accountId },
      GetAuthorizationTokenCommand: { authorizationData: [{ authorizationToken: token }] },
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      DescribeTargetGroupsCommand: { TargetGroups: [{ HealthCheckPath: '/healthz' }] },
      DescribeDBInstancesCommand: { DBInstances: [{ DBInstanceStatus: 'available' }] },
      DescribeSecretCommand: {},
      DescribeLogGroupsCommand: { logGroups: [{ logGroupName: '/ecs/test-backend' }] },
    });
    const out = await captureStdout(() => runDoctor(clients, env, true, { smokeFn: smokeGreen }));
    const parsed = JSON.parse(out) as { ok: boolean; checks: Array<{ name: string; ok: boolean }> };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.checks.length >= 8, true);
    assert.equal(parsed.checks.every((check) => check.ok), true);
  });
});

function cliOpts(over: Partial<ParsedArgs> = {}): ParsedArgs {
  return {
    env: 'staging',
    yes: false,
    ci: false,
    skipMigrate: false,
    migrateOnly: false,
    backendOnly: false,
    allowContractMigrations: false,
    help: false,
    version: false,
    json: false,
    dryRun: false,
    ...over,
  };
}

describe('runAction dispatch honors --dry-run end-to-end (the no-mutation promise)', () => {
  const READ_ONLY = [
    'DescribeServicesCommand',
    'DescribeTaskDefinitionCommand',
    'ListTaskDefinitionsCommand',
    'DescribeImagesCommand',
  ];

  function appRepo(withContractMigration: boolean): string {
    const root = mkdtempSync(join(tmpdir(), 'uct-dispatch-'));
    mkdirSync(join(root, 'backend/src/db/migrations'), { recursive: true });
    writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
    writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
    if (withContractMigration) {
      writeFileSync(
        join(root, 'backend/src/db/migrations/V0001__drop.sql'),
        'DROP TABLE residents;\n',
      );
    }
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'], {
      cwd: root,
    });
    execFileSync('git', ['tag', 'v1.0.0'], { cwd: root });
    return root;
  }

  const settledService = {
    services: [
      {
        taskDefinition: `${FAMILY}:42`,
        deployments: [
          { status: 'PRIMARY', rolloutState: 'COMPLETED', taskDefinition: `${FAMILY}:42` },
        ],
      },
    ],
  };

  it('deploy --dry-run treats source-only CONTRACT findings as non-blocking hints', async () => {
    const root = appRepo(true);
    const savedExitCode = process.exitCode;
    try {
      const { clients, calls } = fakeClients({
        DescribeServicesCommand: settledService,
        // Live-basis derivation fails -> fallback scans ALL migration files.
        DescribeTaskDefinitionCommand: () => {
          throw new Error('unavailable');
        },
      });
      await runAction('deploy', clients, env, root, {
        commandMode: true,
        opts: cliOpts({ dryRun: true, ci: true }),
      });
      assert.equal(
        calls.every((c) => READ_ONLY.includes(c.name)),
        true,
        JSON.stringify(calls.map((c) => c.name)),
      );
      // Dry-run cannot run the selected Flyway image without placing an ECS
      // task. Only the real run's Flyway-Pending plan is authoritative.
      assert.notEqual(process.exitCode, 1);
    } finally {
      process.exitCode = savedExitCode;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rollback --dry-run and prune --dry-run mutate nothing through the dispatch', async () => {
    for (const action of ['rollback', 'prune'] as const) {
      const { clients, calls } = fakeClients({
        DescribeServicesCommand: { services: [{ taskDefinition: `${FAMILY}:42` }] },
        ListTaskDefinitionsCommand: { taskDefinitionArns: [`${FAMILY}:42`, `${FAMILY}:41`] },
      });
      await runAction(action, clients, env, undefined, {
        commandMode: true,
        opts: cliOpts({ dryRun: true }),
      });
      assert.equal(
        calls.every((c) => READ_ONLY.includes(c.name)),
        true,
        `${action}: ${JSON.stringify(calls.map((c) => c.name))}`,
      );
    }
  });

  it('build --dry-run touches NO AWS at all (a real build would push)', async () => {
    const root = appRepo(false);
    try {
      const { clients, calls } = fakeClients({});
      await runAction('build', clients, env, root, {
        commandMode: true,
        opts: cliOpts({ dryRun: true, targets: ['backend', 'flyway'] }),
      });
      assert.equal(calls.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('read-only actions REJECT --dry-run instead of silently ignoring it', async () => {
    const { clients } = fakeClients({});
    for (const action of ['status', 'logs', 'doctor']) {
      await assert.rejects(
        runAction(action, clients, env, undefined, {
          commandMode: true,
          opts: cliOpts({ dryRun: true }),
        }),
        /--dry-run is not applicable/,
        action,
      );
    }
  });
});

describe('command-mode deploy/migrate uses the clack reporter path, never Ink', () => {
  // The load-bearing contract Task 4 introduces: reporter selection is
  //   interactiveTty = !commandMode && !ci && isTTY
  // so command mode ALWAYS resolves to clack and NOTHING mounts Ink — even
  // with a real TTY attached. If a regression let command mode take the Ink
  // branch, render() would mount and this call would never resolve (Ink only
  // exits on a keypress/unmount), so this test TIMING OUT is exactly the
  // regression signal. Resolving (here: rejecting at the ECR-login build step,
  // via the injected clack reporter's stageFailed('build', …)) proves the run
  // routed through runDeploy → build on the clack path.
  function appRepoWithCleanMigration(): string {
    const root = mkdtempSync(join(tmpdir(), 'uct-clack-'));
    mkdirSync(join(root, 'backend/src/db/migrations'), { recursive: true });
    writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
    writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
    mkdirSync(join(root, 'scripts'));
    copyFileSync(IDENTITY_FIXTURE, join(root, 'scripts', 'deployment-identity.mjs'));
    // A clean, additive migration so the CI migration-safety preflight passes
    // (ok:true) without any interactive prompt and we reach the build step.
    writeFileSync(
      join(root, 'backend/src/db/migrations/V0001__additive.sql'),
      'CREATE TABLE a (id int);\n',
    );
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'], {
      cwd: root,
    });
    execFileSync('git', ['tag', 'v1.0.0'], { cwd: root });
    return root;
  }

  it('buildBackendImages reports the build stage through the injected reporter (ECR-login failure → stageFailed(build))', async () => {
    // Task 4 threads a DeployReporter through the build so the live Ink panel
    // and clack share ONE build-progress source. Injecting a captureReporter
    // proves build.ts emits typed 'build' stage events instead of calling
    // clack inline — no docker needed: the ECR-login failure surfaces the
    // build-stage failure event.
    const root = appRepoWithCleanMigration();
    const { reporter, events } = captureReporter();
    try {
      const { clients } = fakeClients({
        GetAuthorizationTokenCommand: () => {
          throw new Error('ECR-AUTH-SENTINEL');
        },
      });
      await assert.rejects(
        buildBackendImages(clients, env, ['flyway'], { kind: 'local', path: root }, reporter),
        /ECR-AUTH-SENTINEL/,
      );
      assert.ok(
        events.some((e) => e.t === 'failed' && e.stage === 'build'),
        `expected a build-stage failure event; got ${JSON.stringify(events)}`,
      );
      assert.ok(events.every((e) => e.t === 'note' || e.stage === 'build'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('command-mode migrate with a TTY attached reaches the build step via clack and never mounts Ink', { timeout: 60_000 }, async () => {
    const root = appRepoWithCleanMigration();
    const realTty = process.stdout.isTTY;
    const savedExitCode = process.exitCode;
    try {
      // Force a TTY: the ONLY thing keeping command mode off the Ink branch
      // is the commandMode guard in the interactiveTty computation.
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      // Script the ECR auth to fail with a distinctive marker: the build's
      // reporter.stageFailed('build', 'ECR login failed: …') path re-throws it,
      // so the rejection reaching us proves we ran through the clack build path.
      const { clients } = fakeClients({
        GetAuthorizationTokenCommand: () => {
          throw new Error('ECR-AUTH-SENTINEL');
        },
      });
      await assert.rejects(
        runAction('migrate', clients, env, root, {
          commandMode: true,
          opts: cliOpts({ ci: true }),
        }),
        /ECR-AUTH-SENTINEL/,
      );
    } finally {
      Object.defineProperty(process.stdout, 'isTTY', { value: realTty, configurable: true });
      process.exitCode = savedExitCode;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("runAction 'status' dispatch keeps the command-mode one-shot contract", () => {
  // The commandMode guard is the locked 'command-mode unchanged' contract:
  // if it regressed, `uct status --json` would mount the Ink dashboard and
  // never resolve. runDashboard only resolves on a keypress, so this test
  // TIMING OUT (never resolving) is exactly the regression signal; resolving
  // with one JSON line proves the dispatch routed to showStatus (UCT-12:
  // nothing renders).
  it("'status --json' in command mode prints one-shot JSON and resolves", { timeout: 60_000 }, async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            taskDefinition: `${FAMILY}:42`,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: {
        DBInstances: [{ DBInstanceStatus: 'available', Endpoint: { Address: 'db.internal' } }],
      },
    });
    const out = await captureStdout(() =>
      runAction('status', clients, env, undefined, {
        commandMode: true,
        opts: cliOpts({ json: true }),
        statusDeps: { smokeFn: smokeGreen }, // hermetic: no real HTTPS probes
      }),
    );
    // Exactly one newline-terminated JSON object on stdout — the CI contract.
    assert.equal(out.trim().split('\n').length, 1);
    const parsed = JSON.parse(out) as {
      env: string;
      service: { rollout: string; running: number };
      rds: { status: string };
    };
    assert.equal(parsed.env, 'staging');
    assert.equal(parsed.service.rollout, 'COMPLETED');
    assert.equal(parsed.service.running, 2);
    assert.equal(parsed.rds.status, 'available');
  });
});

describe('dry-run edge branches', () => {
  it('rollbackDryRun reports when there is NO previous revision, read-only', async () => {
    const { clients, calls } = fakeClients({
      DescribeServicesCommand: { services: [{ taskDefinition: `${FAMILY}:42` }] },
      ListTaskDefinitionsCommand: { taskDefinitionArns: [`${FAMILY}:42`] },
    });
    await rollbackDryRun(clients, env);
    assert.equal(
      calls.every((c) =>
        ['DescribeServicesCommand', 'ListTaskDefinitionsCommand'].includes(c.name),
      ),
      true,
    );
  });
});

describe('dry-run override parity', () => {
  it('with --allow-contract-migrations, contract findings do not block the preview', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-override-'));
    const savedExitCode = process.exitCode;
    try {
      mkdirSync(join(root, 'backend/src/db/migrations'), { recursive: true });
      writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
      writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
      writeFileSync(join(root, 'backend/src/db/migrations/V0001__drop.sql'), 'DROP TABLE x;\n');
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'], {
        cwd: root,
      });
      const { clients } = fakeClients({
        DescribeServicesCommand: {
          services: [
            {
              taskDefinition: `${FAMILY}:42`,
              deployments: [
                { status: 'PRIMARY', rolloutState: 'COMPLETED', taskDefinition: `${FAMILY}:42` },
              ],
            },
          ],
        },
        DescribeTaskDefinitionCommand: () => {
          throw new Error('unavailable'); // fallback scan
        },
      });
      await deployDryRun(
        clients,
        env,
        { kind: 'local', path: root },
        { deployBackend: true, runMigrate: true },
        { allowContractMigrations: true },
      );
      // Parity with reality: the real run would proceed under the override.
      assert.notEqual(process.exitCode, 1);
    } finally {
      process.exitCode = savedExitCode;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('dry-run migrate-only parity', () => {
  it('reports an in-flight rollout as informational (no exit 1) — the real migrate does not refuse', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uct-migdry-'));
    const savedExitCode = process.exitCode;
    try {
      mkdirSync(join(root, 'backend/src/db/migrations'), { recursive: true });
      writeFileSync(join(root, 'backend/Dockerfile'), 'FROM scratch\n');
      writeFileSync(join(root, 'backend/flyway.Dockerfile'), 'FROM scratch\n');
      writeFileSync(
        join(root, 'backend/src/db/migrations/V0001__additive.sql'),
        'CREATE TABLE a (id int);\n',
      );
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'], {
        cwd: root,
      });

      const inFlight = {
        services: [
          {
            taskDefinition: `${FAMILY}:42`,
            deployments: [
              { status: 'PRIMARY', rolloutState: 'IN_PROGRESS', taskDefinition: `${FAMILY}:42` },
              { status: 'ACTIVE', rolloutState: 'COMPLETED', taskDefinition: `${FAMILY}:41` },
            ],
          },
        ],
      };
      const { clients } = fakeClients({
        DescribeServicesCommand: inFlight,
        DescribeTaskDefinitionCommand: () => {
          throw new Error('unavailable'); // clean-SQL fallback scan
        },
      });
      const out = await captureStdout(() =>
        deployDryRun(clients, env, { kind: 'local', path: root }, { deployBackend: false, runMigrate: true }),
      );
      // In-flight is informational for migrate-only: no blocking exit code.
      assert.notEqual(process.exitCode, 1);
      assert.match(
        out,
        /render Flyway task definition → validate task secrets → register fresh Flyway revision → RunTask → gate on exit 0/,
      );
    } finally {
      process.exitCode = savedExitCode;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('--json red paths', () => {
  it('doctor --json reports ok:false when a check fails', async () => {
    const { clients } = fakeClients({
      GetCallerIdentityCommand: { Account: env.accountId },
      GetAuthorizationTokenCommand: () => {
        throw new Error('AccessDenied');
      },
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      DescribeTargetGroupsCommand: { TargetGroups: [{ HealthCheckPath: '/healthz' }] },
      DescribeDBInstancesCommand: { DBInstances: [{ DBInstanceStatus: 'available' }] },
      DescribeSecretCommand: {},
      DescribeLogGroupsCommand: { logGroups: [{ logGroupName: '/ecs/test-backend' }] },
    });
    const out = await captureStdout(() => runDoctor(clients, env, true, { smokeFn: smokeGreen }));
    const parsed = JSON.parse(out) as { ok: boolean; checks: Array<{ name: string; ok: boolean }> };
    assert.equal(parsed.ok, false);
    assert.equal(parsed.checks.find((c) => c.name === 'ecr')?.ok, false);
  });
});

describe('requiresAccount (account guard gates every cloud mutation)', () => {
  // The frontend build now uploads an artifact to S3, so a command-mode
  // `uct build --targets cac` mutates the cloud and MUST run assertAccount
  // first — the old backend/flyway-only carve-out would have skipped it.
  it('requires the account guard for a frontend-only build', () => {
    assert.equal(requiresAccount('build'), true);
  });
  it('requires it for backend build + deploy/migrate/rollback/prune', () => {
    for (const a of ['deploy', 'migrate', 'rollback', 'prune']) assert.equal(requiresAccount(a), true);
  });
  it('interactive mode (no action) always requires it', () => {
    assert.equal(requiresAccount(undefined), true);
  });
  it('does not require it for help', () => {
    assert.equal(requiresAccount('help'), false);
  });
});

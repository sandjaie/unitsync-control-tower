import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  findInfraContractDrift,
  parseFlatInfraOutputs,
  stagingInfraContract,
} from '../backend/src/config/infra-contract.js';
import { ARTIFACTS_BUCKET, resolveEnv } from '../backend/src/config/environments.js';

const FIXTURE = join(process.cwd(), 'tests/fixtures/staging-infra-outputs.flat');
const SCRIPT = join(process.cwd(), 'scripts/check-infra-contract.mjs');
const contract = stagingInfraContract(resolveEnv('staging'), ARTIFACTS_BUCKET);

function runGate(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, ...args], {
    encoding: 'utf8',
    env,
  });
}

describe('infrastructure output contract', () => {
  it('declares the complete required output surface explicitly', () => {
    assert.deepEqual(
      contract.map((item) => `${item.stack}.${item.output}`),
      [
        'envs/shared/artifacts.bucket_name',
        'envs/shared/registry.repository_url',
        'envs/shared/registry.migrate_repository_url',
        'envs/staging/app-config.runtime_secret_arn',
        'envs/staging/app-config.runtime_secret_keys',
        'envs/staging/app-config.database_url_secret_arn',
        'envs/staging/app-config.config_parameter_names',
        'envs/staging/backend-service.ecs_cluster_name',
        'envs/staging/backend-service.ecs_service_name',
        'envs/staging/backend-service.backend_task_family',
        'envs/staging/backend-service.flyway_task_family',
        'envs/staging/backend-service.ecs_execution_role_arn',
        'envs/staging/backend-service.ecs_task_role_arn',
        'envs/staging/backend-service.backend_log_group_arn',
        'envs/staging/backend-service.flyway_log_group_arn',
        'envs/staging/backend-service.task_cpu',
        'envs/staging/backend-service.task_memory',
        'envs/staging/backend-service.container_port',
        'envs/staging/backend-service.assign_public_ip',
        'envs/staging/cache.redis_endpoint',
        'envs/staging/cache.redis_port',
        'envs/staging/cache.redis_auth_token_secret_arn',
        'envs/staging/frontend-cac.bucket_name',
        'envs/staging/frontend-cac.distribution_id',
        'envs/staging/frontend-platform.bucket_name',
        'envs/staging/frontend-platform.distribution_id',
        'envs/staging/ingress.target_group_arn',
        'envs/staging/network.backend_subnet_ids',
        'envs/staging/network.backend_sg_id',
        'envs/staging/postgres.database_endpoint',
        'envs/staging/postgres.database_port',
        'envs/staging/postgres.database_password_secret_arn',
        'envs/staging/storage.media_bucket_name',
        'envs/staging/storage.uploads_bucket_name',
        'envs/staging/storage.reports_bucket_name',
      ],
    );
  });

  it('parses a representative flat dump and accepts matching committed config', () => {
    const outputs = parseFlatInfraOutputs(readFileSync(FIXTURE, 'utf8'));
    assert.deepEqual(findInfraContractDrift(outputs, contract), []);
  });

  it('reports changed and missing outputs', () => {
    const changed = readFileSync(FIXTURE, 'utf8')
      .replace('task_cpu=512', 'task_cpu=1024')
      .replace(/^container_port=.*$/m, '');
    const drift = findInfraContractDrift(parseFlatInfraOutputs(changed), contract);
    assert.deepEqual(
      drift.map((item) => [item.output, item.actual]),
      [
        ['task_cpu', '1024'],
        ['container_port', undefined],
      ],
    );
  });

  it('runs the real --input CLI and reports drift with exit 1', () => {
    const pass = runGate(['--input', FIXTURE]);
    assert.equal(pass.status, 0, pass.stderr);
    assert.match(pass.stdout, /verified \(35 outputs\)/);

    const root = mkdtempSync(join(tmpdir(), 'uct-contract-drift-'));
    const file = join(root, 'drift.flat');
    try {
      writeFileSync(file, readFileSync(FIXTURE, 'utf8').replace('task_memory=1024', 'task_memory=2048'));
      const fail = runGate(['--input', file]);
      assert.equal(fail.status, 1);
      assert.match(fail.stderr, /task_memory.*expected "1024".*got "2048"/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects invalid arguments and gives an SSO/manual-dump remedy on dump failure', () => {
    const invalid = runGate(['--unknown']);
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /Usage:/);

    const unreadable = runGate(['--input', join(tmpdir(), 'does-not-exist.flat')]);
    assert.equal(unreadable.status, 2);
    assert.match(unreadable.stderr, /Could not read infrastructure output input/);
    assert.match(unreadable.stderr, /Log in to unitsync-shared-admin.*unitsync-staging-admin/s);

    const errorRoot = mkdtempSync(join(tmpdir(), 'uct-contract-error-input-'));
    const errorFile = join(errorRoot, 'error.flat');
    try {
      writeFileSync(errorFile, '# envs/staging/backend-service (test)\nERROR=SSO expired\n');
      const failedInput = runGate(['--input', errorFile]);
      assert.equal(failedInput.status, 2);
      assert.match(failedInput.stderr, /Log in to unitsync-shared-admin.*unitsync-staging-admin/s);
      assert.doesNotMatch(failedInput.stderr, /contract drift detected/);
    } finally {
      rmSync(errorRoot, { recursive: true, force: true });
    }

    const root = mkdtempSync(join(tmpdir(), 'uct-contract-infra-'));
    const scripts = join(root, 'scripts');
    const dumper = join(scripts, 'dump-staging-outputs.sh');
    try {
      mkdirSync(scripts, { recursive: true });
      writeFileSync(dumper, '#!/bin/sh\nprintf "SSO expired\\n" >&2\nexit 1\n');
      chmodSync(dumper, 0o755);
      const failedDump = runGate([], { ...process.env, UNITSYNC_AWS_INFRA: root });
      assert.equal(failedDump.status, 2);
      assert.match(failedDump.stderr, /Infrastructure output dump failed/);
      assert.doesNotMatch(failedDump.stderr, /SSO expired/);
      assert.match(failedDump.stderr, /Log in to unitsync-shared-admin.*unitsync-staging-admin/s);
      assert.match(failedDump.stderr, /--input <file>/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

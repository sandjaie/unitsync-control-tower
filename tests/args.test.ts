import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArgs } from '../cli/src/cli/args.js';

describe('parseArgs', () => {
  it('parses deploy safety and automation flags', () => {
    const parsed = parseArgs([
      'node',
      'uct',
      'deploy',
      '--env=staging',
      '--repo',
      '/tmp/unitsync',
      '--yes',
      '--ci',
      '--skip-migrate',
      '--allow-contract-migrations',
      '--since=15',
      '--keep',
      '30',
    ]);

    assert.deepEqual(parsed, {
      action: 'deploy',
      env: 'staging',
      repo: '/tmp/unitsync',
      yes: true,
      ci: true,
      skipMigrate: true,
      migrateOnly: false,
      backendOnly: false,
      allowContractMigrations: true,
      help: false,
      version: false,
      json: false,
      dryRun: false,
      sinceMinutes: 15,
      keep: 30,
    });
  });

  it('expands and deduplicates build target aliases in selection order', () => {
    const parsed = parseArgs([
      'node',
      'uct',
      'build',
      '--targets',
      'backend,frontends',
      '--target=flyway',
      '--targets',
      'backend',
    ]);

    assert.deepEqual(parsed.targets, ['backend', 'cac', 'platform', 'flyway']);
  });

  it('rejects unknown options and targets with clear errors', () => {
    assert.throws(
      () => parseArgs(['node', 'uct', 'deploy', '--bad']),
      /Unknown option '--bad'/,
    );
    assert.throws(
      () => parseArgs(['node', 'uct', 'build', '--targets', 'backend,api']),
      /Unknown build target 'api'/,
    );
    assert.throws(
      () => parseArgs(['node', 'uct', 'deploy', '--yes=true']),
      /Option '--yes' does not take a value/,
    );
  });

  it('rejects missing or invalid numeric option values', () => {
    assert.throws(() => parseArgs(['node', 'uct', 'logs', '--since']), /--since requires a value/);
    assert.throws(() => parseArgs(['node', 'uct', 'prune', '--keep=0']), /--keep must be a positive integer/);
  });

  it('enforces the prune domain floor (keep >= 2) at parse time on every path', () => {
    assert.throws(() => parseArgs(['node', 'uct', 'prune', '--keep=1']), /--keep must be an integer >= 2/);
    assert.throws(() => parseArgs(['node', 'uct', 'deploy', '--keep', '1']), /--keep must be an integer >= 2/);
    assert.equal(parseArgs(['node', 'uct', 'prune', '--keep=2']).keep, 2);
  });
});

describe('--ref', () => {
  it('parses --ref VALUE and --ref=VALUE', () => {
    assert.equal(parseArgs(['node', 'uct', 'build', '--ref', 'v1.4.2']).ref, 'v1.4.2');
    assert.equal(parseArgs(['node', 'uct', 'build', '--ref=develop']).ref, 'develop');
  });

  it('rejects --ref combined with --repo', () => {
    assert.throws(
      () => parseArgs(['node', 'uct', 'build', '--ref', 'develop', '--repo', '/x']),
      /--ref.*--repo|--repo.*--ref/,
    );
  });

  it('is undefined when not passed', () => {
    assert.equal(parseArgs(['node', 'uct', 'build']).ref, undefined);
  });

  it('rejects --ref= with an empty value instead of silently treating it as omitted', () => {
    // A realistic misconfiguration: --ref=$SOME_UNSET_CI_VAR expands to
    // literally "--ref=" in the shell. Silently dropping this (treating it
    // the same as --ref never being passed) would let --ci mode fall
    // through to its develop default instead of failing on bad input.
    assert.throws(() => parseArgs(['node', 'uct', 'build', '--ref=']), /--ref requires a value/);
  });

  it('rejects --repo= with an empty value the same way', () => {
    assert.throws(() => parseArgs(['node', 'uct', 'build', '--repo=']), /--repo requires a value/);
  });
});

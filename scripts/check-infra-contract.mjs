#!/usr/bin/env node
/**
 * File: scripts/check-infra-contract.mjs
 * Purpose: Compare live or pasted flat Terraform outputs with UCT's committed staging registry.
 * Consumers: npm run verify:infra-contract; UnitSync release-this preflight.
 * Feature: Release-time infrastructure drift gate.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ARTIFACTS_BUCKET, resolveEnv } from '../backend/src/config/environments.ts';
import {
  findInfraContractDrift,
  parseFlatInfraOutputs,
  stagingInfraContract,
} from '../backend/src/config/infra-contract.ts';

const args = process.argv.slice(2);
const inputIndex = args.indexOf('--input');
if (args.length > 0 && (inputIndex < 0 || inputIndex + 2 !== args.length)) {
  console.error('Usage: npm run verify:infra-contract -- [--input <flat-output-file>]');
  process.exit(2);
}

function failDump(message) {
  console.error(message);
  console.error('Log in to unitsync-shared-admin and unitsync-staging-admin, then rerun.');
  console.error('Alternatively save a complete pasted --flat dump and pass: --input <file>.');
  process.exit(2);
}

let flat;
if (inputIndex >= 0) {
  try {
    flat = readFileSync(resolve(args[inputIndex + 1]), 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    failDump(`Could not read infrastructure output input: ${detail}`);
  }
} else {
  const candidates = [
    process.env.UNITSYNC_AWS_INFRA,
    join(homedir(), 'infra/unitsync-aws-infra'),
    join(homedir(), 'unitsync-aws-infra'),
  ].filter(Boolean);
  const infraRepo = candidates.find((candidate) =>
    existsSync(join(candidate, 'scripts/dump-staging-outputs.sh')),
  );
  if (!infraRepo) {
    console.error('Could not find unitsync-aws-infra. Set UNITSYNC_AWS_INFRA.');
    process.exit(2);
  }
  const dumped = spawnSync(join(infraRepo, 'scripts/dump-staging-outputs.sh'), ['--flat'], {
    cwd: infraRepo,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  flat = dumped.stdout;
  if (dumped.status !== 0) {
    failDump('Infrastructure output dump failed. Check the AWS SSO profiles and rerun.');
  }
}

if (/^ERROR=/m.test(flat)) {
  failDump('Infrastructure output dump reported an error. Check the AWS SSO profiles and rerun.');
}

const contract = stagingInfraContract(resolveEnv('staging'), ARTIFACTS_BUCKET);
const drift = findInfraContractDrift(parseFlatInfraOutputs(flat), contract);
if (drift.length > 0) {
  console.error('UCT infrastructure contract drift detected:');
  for (const item of drift) {
    console.error(
      `- ${item.stack}.${item.output}: expected ${JSON.stringify(item.expected)}, ` +
        `got ${item.actual === undefined ? '<missing>' : JSON.stringify(item.actual)}`,
    );
  }
  process.exit(1);
}

console.log(`UCT infrastructure contract verified (${contract.length} outputs).`);

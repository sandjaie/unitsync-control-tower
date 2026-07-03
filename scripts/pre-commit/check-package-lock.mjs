#!/usr/bin/env node
/**
 * File: scripts/pre-commit/check-package-lock.mjs
 * Purpose: Verify package.json dependency declarations match package-lock.json.
 * Consumers: .pre-commit-config.yaml.
 * Feature: UnitSync control tower agent guardrails.
 */

import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
const packageLock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const rootLock = packageLock.packages?.[''];

let failed = false;

if (!rootLock) {
  console.error('package-lock.json is missing packages[""] root metadata.');
  process.exit(1);
}

checkSection('dependencies');
checkSection('devDependencies');

if (packageLock.name !== packageJson.name) {
  fail(`package-lock.json name '${packageLock.name}' does not match package.json '${packageJson.name}'`);
}

if (packageLock.version !== packageJson.version) {
  fail(
    `package-lock.json version '${packageLock.version}' does not match package.json '${packageJson.version}'`,
  );
}

if (failed) {
  console.error('Run npm install to refresh package-lock.json.');
  process.exit(1);
}

function checkSection(section) {
  const expected = packageJson[section] ?? {};
  const actual = rootLock[section] ?? {};
  const names = new Set([...Object.keys(expected), ...Object.keys(actual)]);

  for (const name of [...names].sort()) {
    if (expected[name] !== actual[name]) {
      fail(
        `${section}.${name} mismatch: package.json has ${formatValue(expected[name])}, ` +
          `package-lock.json has ${formatValue(actual[name])}`,
      );
    }
  }
}

function fail(message) {
  failed = true;
  console.error(message);
}

function formatValue(value) {
  return value === undefined ? '<missing>' : `'${value}'`;
}

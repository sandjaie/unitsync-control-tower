#!/usr/bin/env node
/**
 * File: scripts/pre-commit/check-source-headers.mjs
 * Purpose: Enforce the source file header convention used throughout src/.
 * Consumers: .pre-commit-config.yaml.
 * Feature: UnitSync control tower agent guardrails.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';

const files = process.argv.slice(2);
let failed = false;

for (const file of files) {
  if (!existsSync(file) || !statSync(file).isFile()) continue;

  const normalizedFile = file.replace(/^\.\//, '');
  const header = readFileSync(file, 'utf8').split('\n').slice(0, 24).join('\n');
  const missing = [];

  if (!header.includes(`File: ${normalizedFile}`)) missing.push(`File: ${normalizedFile}`);
  if (!header.includes('Purpose:')) missing.push('Purpose:');
  if (!header.includes('Consumers:')) missing.push('Consumers:');
  if (!header.includes('Feature:')) missing.push('Feature:');

  if (missing.length > 0) {
    failed = true;
    console.error(`${file}: missing source header field(s): ${missing.join(', ')}`);
  }
}

if (failed) process.exit(1);

#!/usr/bin/env node
/**
 * File: scripts/pre-commit/check-commit-message.mjs
 * Purpose: Enforce the commit-message convention from docs/agent-workflow.md:
 *   `type(scope): summary` (scope optional), with the documented type list.
 * Consumers: .pre-commit-config.yaml (commit-msg stage).
 * Feature: UnitSync control tower agent guardrails.
 */

import { readFileSync } from 'node:fs';

// 'feat' accepted as an alias — it is the conventional-commits spelling and
// appears throughout this repo's history; 'feature' is the documented canonical.
const TYPES = ['feature', 'feat', 'fix', 'chore', 'docs', 'test', 'refactor', 'security', 'ci', 'build'];
const PATTERN = new RegExp(`^(${TYPES.join('|')})(\\([a-z0-9][a-z0-9-]*\\))?: \\S.+`);

const messageFile = process.argv[2];
if (!messageFile) {
  console.error('check-commit-message: no commit message file argument.');
  process.exit(1);
}

const firstLine = readFileSync(messageFile, 'utf8').split('\n')[0] ?? '';

// Merge/revert/fixup commits are tool-generated; don't fight them.
if (/^(Merge|Revert|fixup!|squash!)/.test(firstLine)) process.exit(0);

if (!PATTERN.test(firstLine)) {
  console.error(
    `Commit message must match 'type(scope): summary' (scope optional).\n` +
      `  allowed types: ${TYPES.join(', ')}\n` +
      `  got: ${firstLine}`,
  );
  process.exit(1);
}

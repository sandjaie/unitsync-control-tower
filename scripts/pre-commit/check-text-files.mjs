#!/usr/bin/env node
/**
 * File: scripts/pre-commit/check-text-files.mjs
 * Purpose: Non-mutating text hygiene checks for pre-commit.
 * Consumers: .pre-commit-config.yaml.
 * Feature: UnitSync control tower agent guardrails.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';

const files = process.argv.slice(2);
let failed = false;

for (const file of files) {
  if (!existsSync(file) || !statSync(file).isFile()) continue;

  const buffer = readFileSync(file);
  if (buffer.includes(0)) continue;

  const text = buffer.toString('utf8');
  if (text.length === 0) continue;

  if (!text.endsWith('\n')) {
    report(file, 0, 'missing trailing newline');
  }

  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].replace(/\r$/, '');
    const lineNumber = index + 1;
    if (/[ \t]+$/.test(line)) report(file, lineNumber, 'trailing whitespace');
    if (/^(<<<<<<<|=======|>>>>>>>)( |$)/.test(line)) {
      report(file, lineNumber, 'merge conflict marker');
    }
  }
}

if (failed) process.exit(1);

function report(file, line, message) {
  failed = true;
  const location = line > 0 ? `${file}:${line}` : file;
  console.error(`${location}: ${message}`);
}

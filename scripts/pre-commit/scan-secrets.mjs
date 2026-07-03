#!/usr/bin/env node
/**
 * File: scripts/pre-commit/scan-secrets.mjs
 * Purpose: Catch obvious credential literals before they enter git history.
 * Consumers: .pre-commit-config.yaml.
 * Feature: UnitSync control tower agent guardrails.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';

const patterns = [
  {
    name: 'private key block',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  },
  {
    name: 'AWS access key id',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    name: 'AWS secret access key assignment',
    regex: /\baws_secret_access_key\s*=\s*["']?[A-Za-z0-9/+=]{30,}["']?/i,
  },
  {
    name: 'GitHub token',
    regex: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/,
  },
  {
    name: 'npm token',
    regex: /\bnpm_[A-Za-z0-9]{36,}\b/,
  },
  {
    name: 'OpenAI-style API key',
    regex: /\bsk-[A-Za-z0-9_-]{32,}\b/,
  },
  {
    // The secret shape most likely in THIS repo's domain: a connection URL
    // with an embedded password (postgresql://user:pass@host, redis://…).
    name: 'connection URL with embedded credentials',
    regex: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"]{4,}@/i,
  },
  {
    // KEY_PASSWORD/SECRET/TOKEN = <long literal>. Placeholders like <value>,
    // ${VAR}, `xxx`, 'changeme' stay under the length/charset bar.
    name: 'password/secret/token assignment',
    regex: /\b[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN)\s*[=:]\s*["']?[A-Za-z0-9+/=_-]{16,}["']?\s*$/,
  },
];

const files = process.argv.slice(2);
let failed = false;

for (const file of files) {
  if (!existsSync(file) || !statSync(file).isFile()) continue;

  const buffer = readFileSync(file);
  if (buffer.includes(0)) continue;

  const lines = buffer.toString('utf8').split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const hit = patterns.find((pattern) => pattern.regex.test(line));
    if (!hit) continue;

    failed = true;
    console.error(`${file}:${index + 1}: possible ${hit.name}`);
  }
}

if (failed) {
  console.error('Refusing to commit likely credentials. Replace real values with placeholders.');
  process.exit(1);
}

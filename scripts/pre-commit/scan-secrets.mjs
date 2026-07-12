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
    // with an embedded password (a postgres/redis URL of the form
    // scheme, colon-slash-slash, user, colon, password, at-sign, host).
    // Built via concatenation so this source file cannot match its own
    // pattern (the file scans itself).
    name: 'connection URL with embedded credentials',
    // The password class excludes <, >, $, {, } so documented placeholders
    // (<password>, ${DB_PASSWORD}) never trip the scan.
    regex: new RegExp(
      String.raw`\b[a-z][a-z0-9+.-]*:` +
        '//' +
        String.raw`[^\s/:@'"]+:[^\s/@'"<>` +
        '${}' +
        String.raw`]{4,}@`,
      'i',
    ),
  },
  {
    // Key names containing password/secret/token, with underscore-bounded
    // prefixes/suffixes (FLYWAY_PASSWORD, JWT_SECRET_KEY, TOKEN_VALUE) =
    // <long literal>, any key casing; trailing commas and #, ;, // comments
    // allowed. The underscore bound keeps ordinary identifiers like
    // `secrets: SomeType;` from matching; placeholders like <value>, ${VAR},
    // 'changeme' stay under the length/charset bar.
    name: 'password/secret/token assignment',
    regex: /\b(?:[A-Z0-9_]*_)?(?:PASSWORD|SECRET|TOKEN)(?:_[A-Z0-9_]*)?\s*[=:]\s*["']?[A-Za-z0-9+/=_-]{16,}["']?\s*,?\s*(?:(?:[#;]|\/\/).*)?$/i,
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
    const hit = patterns.find((pattern) => {
      // A Secrets Manager ARN is a resource identifier, never the secret value.
      // Mask only that identifier for the generic assignment heuristic; other
      // credential-shaped content on the same line must still be detected.
      const candidate =
        pattern.name === 'password/secret/token assignment'
          ? line.replace(/\barn:[^:\s]+:secretsmanager:[^\s"',]+/g, '<secret-arn>')
          : line;
      return pattern.regex.test(candidate);
    });
    if (!hit) continue;

    failed = true;
    console.error(`${file}:${index + 1}: possible ${hit.name}`);
  }
}

if (failed) {
  console.error('Refusing to commit likely credentials. Replace real values with placeholders.');
  process.exit(1);
}

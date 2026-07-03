import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Run a pre-commit script; return its exit code. */
function runHook(script: string, args: string[]): number {
  try {
    execFileSync(process.execPath, [`scripts/pre-commit/${script}`, ...args], {
      stdio: 'pipe',
    });
    return 0;
  } catch (e) {
    return (e as { status?: number }).status ?? 1;
  }
}

function withTempFile(content: string, fn: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'uct-hook-'));
  const file = join(dir, 'subject.txt');
  try {
    writeFileSync(file, content);
    fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('check-commit-message hook', () => {
  it('accepts the documented convention including scope and the feat alias', () => {
    for (const subject of [
      'fix(deploy): preserve timeout stage',
      'chore: add guardrails',
      'feat: add migration safety preflight',
      'feature(scope-name): something',
      'Merge branch develop',
    ]) {
      withTempFile(`${subject}\n`, (file) => {
        assert.equal(runHook('check-commit-message.mjs', [file]), 0, subject);
      });
    }
  });

  it('rejects malformed subjects', () => {
    for (const subject of [
      'update stuff',
      'Fix: capitalized type',
      'fix missing colon',
      'unknown(scope): type not in list',
      'fix(Bad_Scope): scope charset',
    ]) {
      withTempFile(`${subject}\n`, (file) => {
        assert.equal(runHook('check-commit-message.mjs', [file]), 1, subject);
      });
    }
  });
});

describe('scan-secrets hook', () => {
  it('catches the secret shapes this repo is most likely to leak', () => {
    for (const line of [
      // All fixtures split with + so this test source never contains a
      // matchable literal itself (the scanner scans this file too).
      'DATABASE_URL=postgresql' + '://app:supersecretpw@db.internal:5432/unitsync',
      'FLYWAY_PASS' + 'WORD=aVeryLongSecretValue123456',
      'db_pass' + 'word: "aVeryLongSecretValue123456"',
      'API_TO' + 'KEN=aVeryLongSecretValue123456 // rotate me',
      'JWT_SEC' + 'RET_KEY = "aVeryLongSecretValue123456";',
      // Split so this test source never contains the literal key-assignment shape.
      'aws_secret_access' + '_key = wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
    ]) {
      withTempFile(`${line}\n`, (file) => {
        assert.equal(runHook('scan-secrets.mjs', [file]), 1, line);
      });
    }
  });

  it('passes placeholders and ordinary code', () => {
    for (const line of [
      'DATABASE_URL=postgresql' + '://user:<password>@host/db',
      'FLYWAY_PASSWORD is a task-def secret',
      'const token = res.authorizationData?.[0]?.authorizationToken;',
      'password: decoded.slice(sep + 1),',
    ]) {
      withTempFile(`${line}\n`, (file) => {
        assert.equal(runHook('scan-secrets.mjs', [file]), 0, line);
      });
    }
  });
});

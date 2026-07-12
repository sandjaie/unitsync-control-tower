import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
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

describe('review lane trigger contract', () => {
  it('keeps the deploy-safety lane triggers aligned with the authoritative workflow', () => {
    const workflow = readFileSync('docs/agent-workflow.md', 'utf8');
    const lane = readFileSync('.agents/deploy-safety-reviewer.md', 'utf8');
    const workflowSection = workflow.slice(
      workflow.indexOf('### Deploy Safety Reviewer (conditional)'),
      workflow.indexOf('\nFocus:', workflow.indexOf('### Deploy Safety Reviewer (conditional)')),
    );
    const laneSection = lane.slice(
      lane.indexOf('## When this lane runs'),
      lane.indexOf('\n\nIf none', lane.indexOf('## When this lane runs')),
    );
    const inlineCode = (value: string) => [...value.matchAll(/`([^`]+)`/g)].map((match) => match[1]).sort();

    assert.deepEqual(inlineCode(laneSection), inlineCode(workflowSection));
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
      'API_TO' +
        'KEN=aVeryLongSecretValue123456 // arn:aws:secretsmanager:ap-south-1:111111111111:secret:test/runtime-abc123',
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
      'runtimeArn: ' +
        "'arn:aws:secretsmanager:ap-south-1:111111111111:secret:test/runtime-abc123',",
    ]) {
      withTempFile(`${line}\n`, (file) => {
        assert.equal(runHook('scan-secrets.mjs', [file]), 0, line);
      });
    }
  });
});

describe('check-header-consumers hook', () => {
  function fixtureRepo(consumersLine: string, withTsxImporter = false): string {
    const root = mkdtempSync(join(tmpdir(), 'uct-hdr-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src/a.ts'),
      `/**\n * File: src/a.ts\n * Purpose: fixture.\n * Consumers: ${consumersLine}\n * Feature: fixture.\n */\nexport const a = 1;\n`,
    );
    writeFileSync(
      join(root, 'src/b.ts'),
      `/**\n * File: src/b.ts\n * Purpose: fixture.\n * Consumers: (many)\n * Feature: fixture.\n */\nimport { a } from './a.js';\nexport const b = a;\n`,
    );
    if (withTsxImporter) {
      writeFileSync(
        join(root, 'src/c.tsx'),
        `/**\n * File: src/c.tsx\n * Purpose: fixture.\n * Consumers: (many)\n * Feature: fixture.\n */\nimport { a } from './a.js';\nexport const c = a;\n`,
      );
    }
    return root;
  }

  function runChecker(cwd: string): number {
    try {
      execFileSync(
        process.execPath,
        [join(process.cwd(), 'scripts/pre-commit/check-header-consumers.mjs')],
        { cwd, stdio: 'pipe' },
      );
      return 0;
    } catch (e) {
      return (e as { status?: number }).status ?? 1;
    }
  }

  it('flags a header that omits a real importer or names a stale one', () => {
    for (const badLine of ['nobody yet.', 'c.ts.']) {
      const root = fixtureRepo(badLine);
      try {
        assert.equal(runChecker(root), 1, badLine);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it('passes a truthful header', () => {
    const root = fixtureRepo('b.ts.');
    try {
      assert.equal(runChecker(root), 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('sees .tsx importers (a real .tsx importer must be named, and naming it passes)', () => {
    const missing = fixtureRepo('b.ts.', true); // c.tsx imports a.ts but is not named
    try {
      assert.equal(runChecker(missing), 1);
    } finally {
      rmSync(missing, { recursive: true, force: true });
    }
    const truthful = fixtureRepo('b.ts, c.tsx.', true);
    try {
      assert.equal(runChecker(truthful), 0);
    } finally {
      rmSync(truthful, { recursive: true, force: true });
    }
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  scanMigrationSql,
  splitSqlStatements,
  decideMigrationSafety,
  formatContractWarning,
  isMigrationFile,
  parseFlywayInfo,
  acceptPendingMigrationSafety,
  type MigrationSafetyResult,
} from '../backend/src/commands/migration-safety.js';
import { captureReporter } from '../backend/src/reporter.js';

describe('parseFlywayInfo', () => {
  it('uses only Flyway Pending versioned migrations', () => {
    const plan = parseFlywayInfo(`banner\n${JSON.stringify({
      schemaVersion: '0298',
      migrations: [
        { category: 'Versioned', state: 'Success', filepath: '/flyway/sql/V0298__done.sql' },
        { category: 'Versioned', state: 'Pending', filepath: '/flyway/sql/V0299__next.sql' },
        { category: 'Repeatable', state: 'Pending', filepath: '/flyway/sql/R__view.sql' },
      ],
      operation: 'info',
    })}`);
    assert.deepEqual(plan, { schemaVersion: '0298', pendingFiles: ['V0299__next.sql'] });
  });

  it('reports no pending work when the database is already current', () => {
    const plan = parseFlywayInfo(JSON.stringify({
      schemaVersion: '0298',
      migrations: [{ category: 'Versioned', state: 'Success', filepath: '/flyway/sql/V0298__done.sql' }],
      operation: 'info',
    }));
    assert.deepEqual(plan, { schemaVersion: '0298', pendingFiles: [] });
  });

  it('fails closed when a pending row cannot map to a selected source file', () => {
    assert.throws(
      () => parseFlywayInfo(JSON.stringify({
        schemaVersion: '0298',
        migrations: [{ category: 'Versioned', state: 'Pending', filepath: '/flyway/sql/not-a-migration.sql' }],
      })),
      /unsupported pending Flyway migration path/i,
    );
  });
});

describe('acceptPendingMigrationSafety', () => {
  it('passes zero pending migrations without a review prompt', () => {
    const { reporter, events } = captureReporter();
    const accepted = acceptPendingMigrationSafety(
      { ok: true, scannedFiles: [], findings: [], basis: 'Flyway schema 0298; 0 pending' },
      false,
      reporter,
    );
    assert.equal(accepted, true);
    assert.equal(events.some((event) => event.t === 'done' && event.stage === 'migration-safety'), true);
  });

  it('fails closed on a pending contract finding without explicit review', () => {
    const { reporter, events } = captureReporter();
    const accepted = acceptPendingMigrationSafety(
      {
        ok: false,
        scannedFiles: ['backend/src/db/migrations/V0299__unsafe.sql'],
        findings: [{ file: 'V0299__unsafe.sql', rule: 'DROP TABLE', snippet: 'DROP TABLE x' }],
        basis: 'Flyway schema 0298; 1 pending',
      },
      false,
      reporter,
    );
    assert.equal(accepted, false);
    assert.equal(events.some((event) => event.t === 'failed' && event.stage === 'migration-safety'), true);
  });
});

describe('scanMigrationSql', () => {
  it('flags destructive and contract-breaking statements', () => {
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0301__unsafe.sql',
      `
        ALTER TABLE residents DROP COLUMN legacy_code;
        ALTER TABLE leases RENAME COLUMN unit_id TO property_unit_id;
        ALTER TABLE invoices ADD COLUMN issued_at timestamptz NOT NULL;
      `,
    );

    assert.deepEqual(
      findings.map((finding) => finding.rule),
      ['DROP COLUMN', 'RENAME', 'ADD COLUMN NOT NULL without DEFAULT'],
    );
  });

  it('ignores SQL comments before applying contract rules', () => {
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0302__comments.sql',
      `
        -- ALTER TABLE residents DROP COLUMN commented_out;
        /*
          DROP TABLE commented_block;
        */
        ALTER TABLE residents ADD COLUMN preferred_name text;
      `,
    );

    assert.deepEqual(findings, []);
  });

  it('allows additive NOT NULL columns when a default is present', () => {
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0303__additive.sql',
      "ALTER TABLE residents ADD COLUMN status text NOT NULL DEFAULT 'active';",
    );

    assert.deepEqual(findings, []);
  });

  it('flags enum value removal patterns', () => {
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0304__enum.sql',
      `
        DELETE FROM pg_enum
        WHERE enumlabel = 'legacy'
          AND enumtypid = 'lease_status'::regtype;
      `,
    );

    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.rule, 'enum value removal');
  });

  it('flags ADD without the optional COLUMN keyword (Postgres allows it)', () => {
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0305__add-shorthand.sql',
      'ALTER TABLE residents ADD emergency_contact text NOT NULL;',
    );
    assert.deepEqual(
      findings.map((f) => f.rule),
      ['ADD COLUMN NOT NULL without DEFAULT'],
    );
  });

  it('does not let a DEFAULT on a sibling column vouch for a defaultless one', () => {
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0306__multi-add.sql',
      "ALTER TABLE residents ADD COLUMN a int NOT NULL, ADD COLUMN b int NOT NULL DEFAULT 0;",
    );
    assert.deepEqual(
      findings.map((f) => f.rule),
      ['ADD COLUMN NOT NULL without DEFAULT'],
    );
  });

  it('does not flag ADD CONSTRAINT as a column addition', () => {
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0307__constraint.sql',
      "ALTER TABLE residents ADD CONSTRAINT chk_status CHECK (status IS NOT NULL);",
    );
    assert.deepEqual(findings, []);
  });
});

describe('splitSqlStatements', () => {
  it('does not split on semicolons inside dollar-quoted bodies', () => {
    const statements = splitSqlStatements(
      "DO $$ BEGIN PERFORM 1; PERFORM 2; END $$ LANGUAGE plpgsql;\nSELECT 1",
    );
    assert.equal(statements.length, 2);
    assert.match(statements[0] ?? '', /PERFORM 1; PERFORM 2;/);
  });

  it('does not split on semicolons inside tagged dollar quotes or strings', () => {
    const statements = splitSqlStatements(
      "CREATE FUNCTION f() RETURNS void AS $fn$ SELECT 'a;b'; $fn$ LANGUAGE sql;\nSELECT ';'",
    );
    assert.equal(statements.length, 2);
  });

  it('recognizes dollar-quote tags containing digits ($q1$)', () => {
    const statements = splitSqlStatements(
      'CREATE FUNCTION g() RETURNS void AS $q1$ SELECT 1; SELECT 2; $q1$ LANGUAGE sql;\nSELECT 3',
    );
    assert.equal(statements.length, 2);
    assert.match(statements[0] ?? '', /SELECT 1; SELECT 2;/);
  });

  it('keeps a destructive statement attached to its trigger keywords', () => {
    // A `;` inside a preceding dollar-quoted body must not fragment the DROP
    // away from its TABLE keyword.
    const findings = scanMigrationSql(
      'backend/src/db/migrations/V0308__do-block.sql',
      'DO $$ BEGIN PERFORM 1; END $$; DROP TABLE residents;',
    );
    assert.deepEqual(
      findings.map((f) => f.rule),
      ['DROP TABLE'],
    );
  });
});

describe('decideMigrationSafety (the policy gate over a scan result)', () => {
  const clean: MigrationSafetyResult = { ok: true, scannedFiles: [], findings: [], basis: 'test' };
  const dirty: MigrationSafetyResult = {
    ok: false,
    scannedFiles: ['V0400__x.sql'],
    findings: [{ file: 'V0400__x.sql', rule: 'DROP TABLE', snippet: 'DROP TABLE x' }],
    basis: 'test',
  };
  const neverConfirm = () => Promise.reject(new Error('confirm must not be called'));

  it('passes a clean scan without prompting', async () => {
    const result = await decideMigrationSafety(clean, { allowContractMigrations: false, ci: true }, neverConfirm);
    assert.equal(result.ok, true);
  });

  it('fails CLOSED in CI when findings exist and no override was given', async () => {
    const result = await decideMigrationSafety(dirty, { allowContractMigrations: false, ci: true }, neverConfirm);
    assert.equal(result.ok, false);
  });

  it('passes only with the explicit override flag', async () => {
    const result = await decideMigrationSafety(dirty, { allowContractMigrations: true, ci: true }, neverConfirm);
    assert.equal(result.ok, true);
  });

  it('interactively, a declined confirmation blocks the deploy', async () => {
    const result = await decideMigrationSafety(
      dirty,
      { allowContractMigrations: false, ci: false },
      () => Promise.resolve(false),
    );
    assert.equal(result.ok, false);
  });

  it('interactively, an explicit confirmation proceeds', async () => {
    const result = await decideMigrationSafety(
      dirty,
      { allowContractMigrations: false, ci: false },
      () => Promise.resolve(true),
    );
    assert.equal(result.ok, true);
  });
});

describe('isMigrationFile', () => {
  it('accepts the Flyway naming scheme and rejects everything else', () => {
    assert.equal(isMigrationFile('backend/src/db/migrations/V0301__add_table.sql'), true);
    assert.equal(isMigrationFile('V0301__add_table.sql'), true);
    assert.equal(isMigrationFile('V301__short.sql'), false);
    assert.equal(isMigrationFile('R__repeatable.sql'), false);
    assert.equal(isMigrationFile('V0301__add_table.sql.bak'), false);
  });
});

describe('formatContractWarning output cap (scan-all must stay survivable)', () => {
  function findingsN(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      file: `backend/src/db/migrations/V${String(i).padStart(4, '0')}__m.sql`,
      rule: 'DROP COLUMN',
      snippet: `ALTER TABLE t DROP COLUMN c${i}`,
    }));
  }

  it('shows every finding when at or under the cap', () => {
    const text = formatContractWarning({
      ok: false,
      scannedFiles: [],
      findings: findingsN(12),
      basis: 'test',
    });
    assert.equal(text.includes('V0000__m.sql'), true);
    assert.equal(text.includes('V0011__m.sql'), true);
    assert.equal(/and \d+ more/.test(text), false);
  });

  it('caps the rendered list and reports how many more were hidden', () => {
    const text = formatContractWarning({
      ok: false,
      scannedFiles: [],
      findings: findingsN(30),
      basis: 'scanned ALL 290 migration file(s) as fallback',
    });
    assert.equal(text.includes('V0000__m.sql'), true); // first shown
    assert.equal(text.includes('V0011__m.sql'), true); // 12th shown
    assert.equal(text.includes('V0012__m.sql'), false); // 13th hidden
    assert.match(text, /… and 18 more/); // 30 - 12
    // Must point at a command that actually lists all findings: deploy/migrate
    // do NOT honor --json, so the suffix directs the operator to --dry-run.
    assert.match(text, /--dry-run/);
    assert.doesNotMatch(text, /--json/);
  });

  it('can render the complete finding set for the web review window', () => {
    const all = findingsN(30);
    const text = formatContractWarning({ ok: false, scannedFiles: [], findings: all, basis: 'test' }, all.length);
    assert.equal(text.includes('V0029__m.sql'), true);
    assert.doesNotMatch(text, /and \d+ more/);
  });
});

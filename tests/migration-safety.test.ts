import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanMigrationSql } from '../src/commands/migration-safety.js';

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
});

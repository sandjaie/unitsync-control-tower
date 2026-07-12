/**
 * File: backend/src/commands/migration-safety.ts
 * Purpose: Preflight guardrail for UnitSync's forward-only deploy contract.
 *   Before Flyway runs, ask the selected Flyway image for the database's
 *   pending migrations, then scan only those files for contract SQL.
 * Consumers: backend/src/commands/deploy-orchestration.ts, backend/src/control-tower.ts
 * Feature: UnitSync deploy control tower — migration safety preflight.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { AwsClients } from '../aws/clients.js';
import { runFlywayInfo } from '../aws/ecs.js';
import { flywayTaskLog } from '../aws/logs.js';
import type { EnvConfig } from '../config/environments.js';
import { assertAppRepo } from '../build/docker.js';
import { materializeSourceRef, type SourceRef } from '../build/source-ref.js';
import type { DeployReporter } from '../reporter.js';

interface ContractRule {
  readonly id: string;
  readonly label: string;
  readonly test: (statement: string) => boolean;
}

export interface ContractMigrationFinding {
  readonly file: string;
  readonly rule: string;
  readonly snippet: string;
}

export interface MigrationSafetyResult {
  readonly ok: boolean;
  readonly scannedFiles: string[];
  readonly findings: ContractMigrationFinding[];
  readonly basis: string;
  readonly schemaVersion?: string | null;
  readonly flywayTaskDefinitionArn?: string;
}

export interface FlywayMigrationPlan {
  readonly schemaVersion: string | null;
  readonly pendingFiles: string[];
}

const MIGRATION_DIR = 'backend/src/db/migrations';
const MIGRATION_FILE = /^V[0-9]{4}__.+\.sql$/;

/** Whether a path's basename matches the Flyway migration naming scheme. */
export function isMigrationFile(name: string): boolean {
  return MIGRATION_FILE.test(basename(name));
}

const CONTRACT_RULES: readonly ContractRule[] = [
  {
    id: 'drop-column',
    label: 'DROP COLUMN',
    test: (statement) => /\bDROP\s+COLUMN\b/i.test(statement),
  },
  {
    id: 'drop-table',
    label: 'DROP TABLE',
    test: (statement) => /\bDROP\s+TABLE\b/i.test(statement),
  },
  {
    id: 'drop-constraint',
    label: 'DROP CONSTRAINT',
    test: (statement) => /\bDROP\s+CONSTRAINT\b/i.test(statement),
  },
  {
    id: 'rename',
    label: 'RENAME',
    test: (statement) => /\bRENAME\s+(COLUMN|TO)\b/i.test(statement),
  },
  {
    id: 'set-not-null',
    label: 'SET NOT NULL',
    test: (statement) => /\bALTER\s+COLUMN\b[\s\S]*?\bSET\s+NOT\s+NULL\b/i.test(statement),
  },
  {
    id: 'add-not-null-without-default',
    label: 'ADD COLUMN NOT NULL without DEFAULT',
    // Postgres allows `ADD` without the COLUMN keyword, and one ALTER TABLE can
    // add several columns — so evaluate each ADD clause on its own (a DEFAULT
    // on a sibling column must not vouch for this one).
    test: (statement) =>
      addColumnClauses(statement).some(
        (clause) => /\bNOT\s+NULL\b/i.test(clause) && !/\bDEFAULT\b/i.test(clause),
      ),
  },
  {
    id: 'drop-type',
    label: 'DROP TYPE',
    test: (statement) => /\bDROP\s+TYPE\b/i.test(statement),
  },
  {
    id: 'enum-removal',
    label: 'enum value removal',
    test: (statement) =>
      /\bDELETE\s+FROM\s+pg_enum\b/i.test(statement) ||
      /\bALTER\s+TYPE\b[\s\S]*?\bRENAME\s+VALUE\b/i.test(statement),
  },
];

/**
 * The `ADD [COLUMN] …` clauses of a statement (excluding `ADD CONSTRAINT`),
 * each clause cut at the next top-level comma.
 */
function addColumnClauses(statement: string): string[] {
  const clauses: string[] = [];
  const re = /\bADD\s+(?:COLUMN\s+)?(?!CONSTRAINT\b)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(statement)) !== null) {
    const rest = statement.slice(match.index + match[0].length);
    const end = topLevelCommaIndex(rest);
    clauses.push(rest.slice(0, end === -1 ? undefined : end));
  }
  return clauses;
}

/** Index of the first comma outside parentheses/quotes, or -1. */
function topLevelCommaIndex(text: string): number {
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === "'") inQuote = false;
      continue;
    }
    if (ch === "'") inQuote = true;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) return i;
  }
  return -1;
}

/** Ask the selected Flyway image for the database's authoritative pending set,
 * then safety-scan only those versioned migration files. */
export async function scanPendingMigrations(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
  migrateImage: string,
  reporter: DeployReporter,
): Promise<MigrationSafetyResult> {
  const root = await materializeSourceRef(sourceRef);
  assertAppRepo(root);
  reporter.stageStart('migration-plan', 'Reading pending migrations from Flyway');

  let info;
  let plan: FlywayMigrationPlan;
  try {
    info = await runFlywayInfo(clients, env, migrateImage);
    if (!info.ok) {
      throw new Error(
        `Flyway info failed (exit ${info.exitCode ?? 'none'})${info.stoppedReason ? `: ${info.stoppedReason}` : ''}.`,
      );
    }
    plan = parseFlywayInfo(await flywayTaskLog(clients, env, info.taskArn));
    reporter.stageDone(
      'migration-plan',
      `Schema ${plan.schemaVersion ?? 'empty'} · ${plan.pendingFiles.length} pending versioned migration(s)`,
    );
  } catch (error) {
    reporter.stageFailed('migration-plan', error instanceof Error ? error.message : String(error));
    throw error;
  }
  reporter.stageStart('migration-safety', 'Scanning pending migration SQL');
  try {
    const files = plan.pendingFiles.map((name) => `${MIGRATION_DIR}/${name}`);
    const missing = files.filter((file) => !existsSync(resolve(root, file)));
    if (missing.length > 0) {
      throw new Error(`Flyway reported pending migration(s) absent from selected source: ${missing.join(', ')}.`);
    }
    const findings = files.flatMap((file) => scanMigrationFile(root, file));
    return {
      ok: findings.length === 0,
      scannedFiles: files,
      findings,
      basis: `Flyway schema ${plan.schemaVersion ?? 'empty'}; ${files.length} pending versioned migration(s)`,
      schemaVersion: plan.schemaVersion,
      flywayTaskDefinitionArn: info.taskDefinitionArn,
    };
  } catch (error) {
    reporter.stageFailed('migration-safety', error instanceof Error ? error.message : String(error));
    throw error;
  }
}

/** Parse `flyway info -outputType=json` and retain only Pending versioned SQL. */
export function parseFlywayInfo(output: string): FlywayMigrationPlan {
  const result = parseFlywayInfoJson(output);
  rejectIgnoredMigrations(result.migrations);
  return {
    schemaVersion: parseFlywaySchemaVersion(result.schemaVersion),
    pendingFiles: pendingFlywayFiles(result.migrations),
  };
}

function parseFlywayInfoJson(output: string): { readonly schemaVersion?: unknown; readonly migrations: unknown[] } {
  const value = parseJsonObjectSlice(output);
  if (!value || typeof value !== 'object') throw new Error('Flyway info returned an invalid result.');
  const result = value as { schemaVersion?: unknown; migrations?: unknown };
  if (!Array.isArray(result.migrations)) throw new Error('Flyway info returned no migrations array.');
  return { schemaVersion: result.schemaVersion, migrations: result.migrations };
}

function parseJsonObjectSlice(output: string): unknown {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Flyway info returned no JSON object.');
  try {
    return JSON.parse(output.slice(start, end + 1)) as unknown;
  } catch (error) {
    throw new Error(`Flyway info returned invalid JSON: ${(error as Error).message}`, { cause: error });
  }
}

function parseFlywaySchemaVersion(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error('Flyway info returned an invalid schemaVersion.');
  }
  return String(value);
}

function rejectIgnoredMigrations(migrations: readonly unknown[]): void {
  const ignored = migrations.filter((migration) =>
    migration && typeof migration === 'object' && (migration as { state?: unknown }).state === 'Ignored',
  );
  if (ignored.length > 0) {
    throw new Error(`Flyway reported ${ignored.length} Ignored migration(s); resolve the version conflict before deploying.`);
  }
}

function pendingFlywayFiles(migrations: readonly unknown[]): string[] {
  return [...new Set(migrations.flatMap(pendingFlywayFile))].sort();
}

function pendingFlywayFile(migration: unknown): string[] {
  if (!migration || typeof migration !== 'object') return [];
  const row = migration as { category?: unknown; state?: unknown; filepath?: unknown };
  if (row.category !== 'Versioned' || row.state !== 'Pending') return [];
  return [pendingMigrationName(row.filepath)];
}

function pendingMigrationName(filepath: unknown): string {
  if (typeof filepath !== 'string') throw new Error('Flyway pending migration has no filepath.');
  const name = filepath.split(/[\\/]/).pop() ?? '';
  if (!isMigrationFile(name)) throw new Error(`Unsupported pending Flyway migration path: ${filepath}.`);
  return name;
}

/** Render and decide the shared web/CLI policy after the authoritative plan. */
export function acceptPendingMigrationSafety(
  result: MigrationSafetyResult,
  allowContractMigrations: boolean,
  reporter: DeployReporter,
  maxShown = result.findings.length,
): boolean {
  if (result.findings.length === 0) {
    reporter.stageDone(
      'migration-safety',
      result.scannedFiles.length
        ? `${result.scannedFiles.length} pending migration file(s), no contract SQL`
        : 'No pending migrations',
    );
    return true;
  }
  reporter.note('migration-safety', formatContractWarning(result, maxShown).split('\n'));
  if (!allowContractMigrations) {
    reporter.stageFailed('migration-safety', `Review required for ${result.findings.length} finding(s)`);
    return false;
  }
  reporter.note('warn', [
    `Proceeding after explicit review of ${result.findings.length} contract-migration finding(s).`,
  ]);
  reporter.stageDone('migration-safety', 'Contract migration review accepted');
  return true;
}

function scanMigrationFile(root: string, file: string): ContractMigrationFinding[] {
  const absolute = resolve(root, file);
  return scanMigrationSql(file, readFileSync(absolute, 'utf8'));
}

export function scanMigrationSql(file: string, sql: string): ContractMigrationFinding[] {
  const statements = splitSqlStatements(stripSqlComments(sql));
  const findings: ContractMigrationFinding[] = [];
  for (const statement of statements) {
    for (const rule of CONTRACT_RULES) {
      if (rule.test(statement)) {
        findings.push({
          file,
          rule: rule.label,
          snippet: compact(statement),
        });
      }
    }
  }
  return findings;
}

/**
 * Split SQL on statement-terminating semicolons ONLY — a `;` inside a string
 * literal or a dollar-quoted body ($$…$$ / $tag$…$tag$, e.g. a DO block or
 * function definition) must not fragment the statement, or a destructive
 * statement could be split away from its trigger keywords.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inQuote = false;
  let dollarTag: string | null = null;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] as string;

    if (dollarTag !== null) {
      if (ch === '$' && sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (inQuote) {
      current += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          current += "'";
          i++; // escaped quote
        } else {
          inQuote = false;
        }
      }
      continue;
    }

    if (ch === "'") {
      inQuote = true;
      current += ch;
      continue;
    }
    if (ch === '$') {
      // Postgres dollar-quote tags: empty ($$) or an identifier that may
      // contain digits after the first character ($q1$).
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0];
      if (tag) {
        dollarTag = tag;
        current += tag;
        i += tag.length - 1;
        continue;
      }
    }
    if (ch === ';') {
      statements.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  statements.push(current);
  return statements.map((statement) => statement.trim()).filter(Boolean);
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--.*$/gm, ' ');
}

function compact(statement: string): string {
  const value = statement.replace(/\s+/g, ' ').trim();
  return value.length <= 160 ? value : `${value.slice(0, 157)}...`;
}

/**
 * Render the complete operator-facing contract-migration warning. The pending
 * set is bounded by Flyway, so truncating findings is no longer necessary.
 */
export function formatContractWarning(
  result: MigrationSafetyResult,
  maxShown = result.findings.length,
): string {
  const shown = result.findings.slice(0, maxShown);
  const hidden = result.findings.length - shown.length;
  const findings = shown
    .map((finding) => `x ${finding.file}\n  ${finding.rule}: ${finding.snippet}`)
    .join('\n');
  const more = hidden > 0 ? `\n… and ${hidden} more` : '';
  return [
    'This violates UnitSync\'s additive-only production migration policy.',
    `Basis: ${result.basis}.`,
    '',
    findings + more,
    '',
    'Forward-only deploy means the DB is NOT rolled back if ECS rolls back the app.',
    'The previous backend must keep working against this schema.',
    'Abort and fix unless this is a deliberate, separately reviewed deprecation.',
  ].join('\n');
}

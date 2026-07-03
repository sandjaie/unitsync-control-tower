/**
 * File: src/commands/migration-safety.ts
 * Purpose: Preflight guardrail for UnitSync's forward-only deploy contract.
 *   Before Flyway runs, scan candidate migration SQL for contract/destructive
 *   statements that would break app rollback after the DB has moved forward.
 * Consumers: index.ts deploy/migrate path.
 * Feature: UnitSync deploy control tower — migration safety preflight.
 */

import * as p from '@clack/prompts';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { AwsClients } from '../aws/clients.js';
import { imageTagsForDigest } from '../aws/ecr.js';
import { liveBackendImage } from '../aws/ecs.js';
import type { EnvConfig } from '../config/environments.js';
import { repoRoot } from '../build/docker.js';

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
}

const MIGRATION_DIR = 'backend/src/db/migrations';
const MIGRATION_FILE = /^V[0-9]{4}__.+\.sql$/;
const LIVE_TAG = /^develop-([0-9a-f]{7,40})(?:-|$)/;
const FALLBACK_SCAN_COUNT = 20;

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
    test: (statement) =>
      /\bADD\s+COLUMN\b[\s\S]*?\bNOT\s+NULL\b/i.test(statement) &&
      !/\bDEFAULT\b/i.test(statement),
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

interface CandidateSelection {
  readonly files: string[];
  readonly basis: string;
  readonly reliable: boolean;
}

/** Scan candidate migration SQL and require confirmation/override on violations. */
export async function confirmMigrationSafety(
  clients: AwsClients,
  env: EnvConfig,
  repoOverride: string | undefined,
  options: { allowContractMigrations: boolean; ci: boolean },
): Promise<MigrationSafetyResult> {
  const result = await scanCandidateMigrations(clients, env, repoOverride);
  if (result.findings.length === 0) {
    p.log.info(`Migration safety preflight: scanned ${result.scannedFiles.length} file(s); no contract SQL found.`);
    return { ...result, ok: true };
  }

  p.note(formatContractWarning(result), 'CONTRACT MIGRATION DETECTED');
  if (options.allowContractMigrations) {
    p.log.warn('Proceeding because --allow-contract-migrations was provided.');
    return { ...result, ok: true };
  }
  if (options.ci) {
    p.log.error('CI deploy blocked. Re-run with --allow-contract-migrations only after explicit review.');
    return { ...result, ok: false };
  }

  const go = await p.confirm({
    message: 'Continue despite this UnitSync additive-only policy violation?',
    initialValue: false,
  });
  if (p.isCancel(go) || !go) return { ...result, ok: false };
  return { ...result, ok: true };
}

async function scanCandidateMigrations(
  clients: AwsClients,
  env: EnvConfig,
  repoOverride: string | undefined,
): Promise<MigrationSafetyResult> {
  const root = repoRoot(repoOverride);
  const fromLive = await migrationFilesChangedSinceLive(clients, env, root);
  const files = fromLive.reliable ? fromLive.files : fallbackLatestMigrations(root);
  const basis =
    fromLive.reliable
      ? fromLive.basis
      : `${fromLive.basis}; scanned newest ${files.length} migration file(s) as fallback`;
  const findings = files.flatMap((file) => scanMigrationFile(root, file));
  return { ok: findings.length === 0, scannedFiles: files, findings, basis };
}

async function migrationFilesChangedSinceLive(
  clients: AwsClients,
  env: EnvConfig,
  root: string,
): Promise<CandidateSelection> {
  try {
    const liveImage = await liveBackendImage(clients, env);
    const digest = liveImage.match(/@(sha256:[0-9a-f]{64})$/)?.[1];
    if (!digest) {
      return { files: [], basis: 'live backend image is not a digest ref', reliable: false };
    }

    const tags = await imageTagsForDigest(clients, env, env.ecr.backendRepo, digest);
    const shortSha = tags.map((tag) => tag.match(LIVE_TAG)?.[1]).find(Boolean);
    if (!shortSha) {
      return {
        files: [],
        basis: `no develop-<sha> tag found for live backend digest ${digest.slice(0, 19)}`,
        reliable: false,
      };
    }

    const liveCommit = git(root, ['rev-parse', '--verify', `${shortSha}^{commit}`]);
    const names = git(root, [
      'diff',
      '--name-only',
      '--diff-filter=AM',
      `${liveCommit}..HEAD`,
      '--',
      MIGRATION_DIR,
    ])
      .split('\n')
      .filter((name) => MIGRATION_FILE.test(basename(name)))
      .sort();
    return { files: names, basis: `changed migrations since live backend ${shortSha}`, reliable: true };
  } catch (e) {
    return {
      files: [],
      basis: `could not derive live backend commit (${(e as Error).message})`,
      reliable: false,
    };
  }
}

function fallbackLatestMigrations(root: string): string[] {
  const dir = join(root, MIGRATION_DIR);
  return readdirSync(dir)
    .filter((name) => MIGRATION_FILE.test(name))
    .sort()
    .slice(-FALLBACK_SCAN_COUNT)
    .map((name) => `${MIGRATION_DIR}/${name}`);
}

function scanMigrationFile(root: string, file: string): ContractMigrationFinding[] {
  const absolute = resolve(root, file);
  return scanMigrationSql(file, readFileSync(absolute, 'utf8'));
}

export function scanMigrationSql(file: string, sql: string): ContractMigrationFinding[] {
  const stripped = stripSqlComments(sql);
  const statements = stripped
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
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

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--.*$/gm, ' ');
}

function compact(statement: string): string {
  const value = statement.replace(/\s+/g, ' ').trim();
  return value.length <= 160 ? value : `${value.slice(0, 157)}...`;
}

function formatContractWarning(result: MigrationSafetyResult): string {
  const findings = result.findings
    .map((finding) => `x ${finding.file}\n  ${finding.rule}: ${finding.snippet}`)
    .join('\n');
  return [
    'This violates UnitSync\'s additive-only production migration policy.',
    `Basis: ${result.basis}.`,
    '',
    findings,
    '',
    'Forward-only deploy means the DB is NOT rolled back if ECS rolls back the app.',
    'The previous backend must keep working against this schema.',
    'Abort and fix unless this is a deliberate, separately reviewed deprecation.',
  ].join('\n');
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

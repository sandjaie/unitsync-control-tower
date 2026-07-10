/**
 * File: backend/src/commands/migration-safety.ts
 * Purpose: Preflight guardrail for UnitSync's forward-only deploy contract.
 *   Before Flyway runs, scan candidate migration SQL for contract/destructive
 *   statements that would break app rollback after the DB has moved forward.
 *   Candidates include WORKING-TREE changes, not just commits — the Docker
 *   build bakes the working tree, so the scan must cover exactly what ships.
 * Consumers: backend/src/commands/deploy-orchestration.ts, backend/src/control-tower.ts, cli/src/commands/dry-run.ts
 * Feature: UnitSync deploy control tower — migration safety preflight.
 */

import * as p from '@clack/prompts';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { AwsClients } from '../aws/clients.js';
import { imageTagsForDigest } from '../aws/ecr.js';
import { liveBackendImage } from '../aws/ecs.js';
import { runFlywayInfo } from '../aws/ecs.js';
import { flywayTaskLog } from '../aws/logs.js';
import type { EnvConfig } from '../config/environments.js';
import { assertAppRepo, shaFromDeployTag, shaFromImageRefTag } from '../build/docker.js';
import { materializeSourceRef, cleanGitEnv, type SourceRef } from '../build/source-ref.js';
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

/** Cap on findings rendered in the operator warning; the fail-safe scan-all
 *  path can surface a large historical backlog and a full dump is unusable.
 *  The gate decision and the returned findings[] are unaffected. */
const MAX_SHOWN_FINDINGS = 12;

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

interface CandidateSelection {
  readonly files: string[];
  readonly basis: string;
  readonly reliable: boolean;
}

export interface MigrationSafetyOptions {
  readonly allowContractMigrations: boolean;
  readonly ci: boolean;
}

/** Scan candidate migration SQL and require confirmation/override on violations. */
export async function confirmMigrationSafety(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
  options: MigrationSafetyOptions,
): Promise<MigrationSafetyResult> {
  const result = await scanCandidateMigrations(clients, env, sourceRef);
  return decideMigrationSafety(result, options, interactiveContractConfirm);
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
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Flyway info returned no JSON object.');

  let value: unknown;
  try {
    value = JSON.parse(output.slice(start, end + 1));
  } catch (error) {
    throw new Error(`Flyway info returned invalid JSON: ${(error as Error).message}`, { cause: error });
  }
  if (!value || typeof value !== 'object') throw new Error('Flyway info returned an invalid result.');
  const result = value as { schemaVersion?: unknown; migrations?: unknown };
  if (!Array.isArray(result.migrations)) throw new Error('Flyway info returned no migrations array.');
  let schemaVersion: string | null = null;
  if (result.schemaVersion !== null && result.schemaVersion !== undefined) {
    if (typeof result.schemaVersion !== 'string' && typeof result.schemaVersion !== 'number') {
      throw new Error('Flyway info returned an invalid schemaVersion.');
    }
    schemaVersion = String(result.schemaVersion);
  }
  const pendingFiles = result.migrations.flatMap((migration) => {
    if (!migration || typeof migration !== 'object') return [];
    const row = migration as { category?: unknown; state?: unknown; filepath?: unknown };
    if (row.category !== 'Versioned' || row.state !== 'Pending') return [];
    if (typeof row.filepath !== 'string') throw new Error('Flyway pending migration has no filepath.');
    const name = row.filepath.split(/[\\/]/).pop() ?? '';
    if (!isMigrationFile(name)) throw new Error(`Unsupported pending Flyway migration path: ${row.filepath}.`);
    return [name];
  });
  return { schemaVersion, pendingFiles: [...new Set(pendingFiles)].sort() };
}

/** Render and decide the shared web/CLI policy after the authoritative plan. */
export function acceptPendingMigrationSafety(
  result: MigrationSafetyResult,
  allowContractMigrations: boolean,
  reporter: DeployReporter,
  maxShown = MAX_SHOWN_FINDINGS,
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

/**
 * The pure(ish) policy gate over a scan result: clean scans pass; findings
 * pass only via the explicit override flag or (interactively) an operator
 * confirmation that defaults to No; CI fails closed. Split from the scan so
 * the gating matrix is unit-testable without AWS or a filesystem.
 */
export async function decideMigrationSafety(
  result: MigrationSafetyResult,
  options: MigrationSafetyOptions,
  confirm: () => Promise<boolean>,
): Promise<MigrationSafetyResult> {
  if (result.findings.length === 0) {
    p.log.info(
      `Migration safety preflight: scanned ${result.scannedFiles.length} file(s); no contract SQL found.`,
    );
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

  return { ...result, ok: await confirm() };
}

async function interactiveContractConfirm(): Promise<boolean> {
  const go = await p.confirm({
    message: 'Continue despite this UnitSync additive-only policy violation?',
    initialValue: false,
  });
  return !p.isCancel(go) && go;
}

/** Exported for tests; production entry is confirmMigrationSafety. */
export async function scanCandidateMigrations(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
): Promise<MigrationSafetyResult> {
  const root = await materializeSourceRef(sourceRef);
  // Same identity check the build performs — a wrong --repo/UNITSYNC_REPO must
  // fail with an actionable message here (the preflight runs first), not as a
  // raw readdir error from the fallback scan.
  assertAppRepo(root);
  const fromLive = await migrationFilesChangedSinceLive(clients, env, root);
  const files = fromLive.reliable ? fromLive.files : allMigrationFiles(root);
  const basis = fromLive.reliable
    ? fromLive.basis
    : `${fromLive.basis}; scanned ALL ${files.length} migration file(s) as fallback`;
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

    // Preferred: the live image is TAG-referenced (…:develop-<sha>) — the sha
    // is already IN the ref, so recover it directly with no ECR round-trip.
    const tagSha = shaFromImageRefTag(liveImage);
    if (tagSha) {
      const commit = tryResolveCommit(root, tagSha);
      if (commit) {
        return diffSinceLive(root, commit, `live backend tag sha ${tagSha}`);
      }
      // Recovered a sha but it is not a commit in this checkout — do NOT trust
      // it as a diff base. Fall through to the digest path / scan-all.
    }

    // Fallback: a DIGEST-referenced image (…@sha256:…) — look the digest's ECR
    // tags up and recover the sha from a recognized deploy tag among them.
    const digest = liveImage.match(/@(sha256:[0-9a-f]{64})$/)?.[1];
    if (!digest) {
      return {
        files: [],
        basis: `live backend image tag is not a recognized deploy tag (${liveImage.split('/').pop()})`,
        reliable: false,
      };
    }
    const tags = await imageTagsForDigest(clients, env, env.ecr.backendRepo, digest);
    const shortSha = tags
      .map((tag) => shaFromDeployTag(tag))
      .find((sha): sha is string => sha !== null);
    if (!shortSha) {
      return {
        files: [],
        basis: `no develop-<sha> tag found for live backend digest ${digest.slice(0, 19)}`,
        reliable: false,
      };
    }
    const commit = tryResolveCommit(root, shortSha);
    if (!commit) {
      return {
        files: [],
        basis: `live backend digest sha ${shortSha} is not a commit in this checkout`,
        reliable: false,
      };
    }
    return diffSinceLive(root, commit, `live backend ${shortSha}`);
  } catch (e) {
    return {
      files: [],
      basis: `could not derive live backend commit (${(e as Error).message})`,
      reliable: false,
    };
  }
}

/** Resolve a (short or full) sha to a commit in `root`, or null if it is not a
 *  real commit here. This is the safety gate: a recovered sha is trusted as a
 *  diff base only after this succeeds. */
function tryResolveCommit(root: string, sha: string): string | null {
  try {
    return git(root, ['rev-parse', '--verify', `${sha}^{commit}`]);
  } catch {
    return null;
  }
}

/** The candidate set of migrations the build would bake that `liveCommit` does
 *  not have: working-tree changes since liveCommit PLUS untracked files. */
function diffSinceLive(root: string, liveCommit: string, shaLabel: string): CandidateSelection {
  // Diff the WORKING TREE against the live commit (no `..HEAD`): the Docker
  // build bakes the working tree, so uncommitted migration edits MUST be in
  // the candidate set. Untracked migration files are unioned in separately —
  // `git diff` cannot see them.
  // --no-renames: a modified-and-renamed migration would otherwise be
  // classified R and slip past the AM filter — Flyway would run it as a new
  // version, unscanned. With renames off it appears as a plain A.
  const changed = git(root, [
    'diff',
    '--name-only',
    '--no-renames',
    '--diff-filter=AM',
    liveCommit,
    '--',
    MIGRATION_DIR,
  ]).split('\n');
  // No --exclude-standard: even a GITIGNORED migration gets baked into the
  // image by the Docker build, so it must be scanned. The isMigrationFile
  // filter keeps editor droppings out of the candidate set.
  const untracked = git(root, ['ls-files', '--others', '--', MIGRATION_DIR]).split('\n');
  const names = [...new Set([...changed, ...untracked])]
    .filter((name) => isMigrationFile(name))
    .sort();
  return {
    files: names,
    basis: `migrations changed since ${shaLabel} (working tree + untracked included)`,
    reliable: true,
  };
}

/**
 * Fallback when the live basis cannot be derived: scan EVERY migration file.
 * A bounded newest-N window would silently leave a large backlog unscanned —
 * over-scanning only costs false-positive prompts, never a missed contract.
 */
function allMigrationFiles(root: string): string[] {
  const dir = join(root, MIGRATION_DIR);
  return readdirSync(dir)
    .filter((name) => MIGRATION_FILE.test(name))
    .sort()
    .map((name) => `${MIGRATION_DIR}/${name}`);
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
 * Render the operator-facing contract-migration warning. Findings are capped
 * at MAX_SHOWN_FINDINGS with a `… and N more` line so the fail-safe scan-all
 * path (which can surface a large historical backlog) stays readable. The cap
 * is unconditional — it also fires on a scoped scan with >12 findings — so the
 * suffix does not assert the scan basis (the `Basis:` line already states it).
 * The web console passes the exact finding count so its review window contains
 * the complete set; terminal output keeps the default cap. Exported for tests;
 * the gate decision and the returned findings[] are unaffected.
 */
export function formatContractWarning(
  result: MigrationSafetyResult,
  maxShown = MAX_SHOWN_FINDINGS,
): string {
  const shown = result.findings.slice(0, maxShown);
  const hidden = result.findings.length - shown.length;
  const findings = shown
    .map((finding) => `x ${finding.file}\n  ${finding.rule}: ${finding.snippet}`)
    .join('\n');
  // The `Basis:` line above already states WHY this many files were scanned
  // (scoped-since-live vs. scan-all fallback); the suffix only reports how many
  // findings were withheld from the display, without re-asserting the basis
  // (the cap is unconditional, so a scoped scan with >12 findings can hit it).
  // Point at `--dry-run`, which lists EVERY finding uncapped (commands/dry-run
  // .ts) — deploy/migrate do not honor `--json`, so it is not a real out here.
  const more = hidden > 0 ? `\n… and ${hidden} more (run with --dry-run to list all)` : '';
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

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: cleanGitEnv() }).trim();
}

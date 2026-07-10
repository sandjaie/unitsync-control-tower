/**
 * File: backend/src/audit.ts
 * Purpose: Durable local audit trail for every mutating operation — one JSON
 *   line per deploy/migrate/rollback/prune run (who ran what, which digests,
 *   which revisions, outcome, failed stage) INCLUDING runs that end in a
 *   thrown refusal. Written to ~/.uct/audit.log (UCT_AUDIT_DIR overrides the
 *   directory; dir 0700 / file 0600); echoed to stdout as JSON when configured
 *   for CI so the future GitHub Actions wrapper can capture it. Auditing must
 *   NEVER break the operation it records — every write/echo failure warns and
 *   continues.
 * Consumers: backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts, backend/src/commands/deploy-orchestration.ts, backend/src/control-tower.ts, cli/src/commands/deploy-orchestration.ts, cli/src/commands/prune.ts, cli/src/commands/rollback.ts, cli/src/index.ts, cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — deploy audit trail (UCT-5).
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { DeployFailedStage, DeployResult } from './commands/deploy.js';
import type { FrontendDeployResult, FrontendFailedStage } from './commands/deploy-frontend.js';

export interface AuditRecord {
  readonly timestamp: string;
  /** Local username — "who" for a single-machine operator tool. */
  readonly user: string;
  readonly env: string;
  readonly action: 'deploy' | 'migrate' | 'rollback' | 'prune';
  readonly ok: boolean;
  readonly failedStage?: DeployFailedStage | FrontendFailedStage;
  /** Operator-facing components affected by this mutation. */
  readonly components?: readonly ('backend' | 'database' | 'cac' | 'platform' | 'task-definitions')[];
  /** Immutable digest refs that were built/deployed, when applicable. */
  readonly images?: readonly string[];
  /** App-repo commit the images were built from, when applicable. */
  readonly gitSha?: string;
  /** Human-readable label of the resolved source ref the images were built
   * from (e.g. "develop (tip)", "v1.4.2", "local:/path"), when applicable. */
  readonly sourceRefLabel?: string;
  readonly preDeployLive?: string;
  readonly deployedTaskDef?: string;
  readonly rolledBackTo?: string;
  /** The artifact bucket key deployed, when the run was a from-artifact
   * frontend deploy (not a rebuild) — e.g. `frontend/cac/stg/0.15.0-develop.gabc1234.tar.gz`. */
  readonly artifact?: string;
  /**
   * Free-text context (truncated to 500 chars). NEVER route error text from
   * credential-bearing paths (ECR login, docker login) into this field — it
   * is persisted verbatim.
   */
  readonly detail?: string;
}

/** Caller supplies the facts; timestamp and user are stamped here. */
export type AuditInput = Omit<AuditRecord, 'timestamp' | 'user'> &
  Partial<Pick<AuditRecord, 'timestamp' | 'user'>>;

const DETAIL_MAX = 500;

let echoToStdout = false;

/** One-time process configuration (index.ts): echo records on stdout in CI. */
export function configureAudit(options: { echo: boolean }): void {
  echoToStdout = options.echo;
}

/** The audit log file path: $UCT_AUDIT_DIR/audit.log or ~/.uct/audit.log. */
export function auditLogPath(): string {
  const dir = process.env.UCT_AUDIT_DIR ?? join(requireHome(), '.uct');
  return join(dir, 'audit.log');
}

/**
 * Build the audit record for a deploy/migrate outcome. Pure — extracted from
 * the dispatch wiring so the field mapping is unit-testable.
 */
export function buildDeployAuditRecord(args: {
  readonly envKey: string;
  readonly action: 'deploy' | 'migrate';
  readonly result: DeployResult;
  readonly images: readonly string[];
  readonly gitSha?: string;
  readonly sourceRefLabel?: string;
}): AuditInput {
  const { result } = args;
  return {
    env: args.envKey,
    action: args.action,
    ok: result.ok,
    ...(result.failedStage ? { failedStage: result.failedStage } : {}),
    images: args.images,
    ...(args.gitSha ? { gitSha: args.gitSha } : {}),
    ...(args.sourceRefLabel ? { sourceRefLabel: args.sourceRefLabel } : {}),
    ...(result.preDeployLive ? { preDeployLive: result.preDeployLive } : {}),
    ...(result.deployedTaskDef ? { deployedTaskDef: result.deployedTaskDef } : {}),
    ...(result.rolledBackTo ? { rolledBackTo: result.rolledBackTo } : {}),
  };
}

/**
 * Build ONE summary audit record for a frontend S3/CloudFront run (UCT-5: every
 * deploy mutation is audited). Pure — extracted so the per-app detail mapping is
 * unit-testable. detail lists each app; recordAudit truncates it to 500 chars.
 */
export function buildFrontendDeployAuditRecord(args: {
  readonly envKey: string;
  readonly results: readonly FrontendDeployResult[];
  readonly sourceRefLabel?: string;
  /** The artifact key deployed, when this run was a from-artifact deploy
   * (not a rebuild) — recorded so the audit trail shows which artifact went
   * out, not just which apps. */
  readonly artifact?: string;
}): AuditInput {
  const failed = args.results.find((result) => !result.ok);
  const detail = args.results
    .map(
      (result) => result.ok
        ? `${result.key}: deployed ${result.uploaded ?? 0} file(s), deleted ${result.deleted ?? 0}; ` +
          `bucket=${result.bucket} dist=${result.distributionId ?? '-'} inv=${result.invalidationId ?? '-'}`
        : `${result.key}: failed at ${result.failedStage ?? 'unknown stage'}; ` +
          `bucket=${result.bucket} dist=${result.distributionId ?? '-'}` +
          (result.reason ? ` — ${result.reason}` : ''),
    )
    .join('; ');
  return {
    env: args.envKey,
    action: 'deploy',
    ok: !failed,
    components: args.results.map((result) => result.key),
    ...(failed?.failedStage ? { failedStage: failed.failedStage } : {}),
    ...(args.sourceRefLabel ? { sourceRefLabel: args.sourceRefLabel } : {}),
    ...(args.artifact ? { artifact: args.artifact } : {}),
    detail,
  };
}

/** Append one record. Never throws — a failed audit write or stdout echo must
 * not turn a completed AWS mutation into a reported failure. */
export function recordAudit(input: AuditInput): void {
  let line: string;
  try {
    const record: AuditRecord = {
      timestamp: input.timestamp ?? new Date().toISOString(),
      user: input.user ?? safeUsername(),
      ...input,
      ...(input.detail !== undefined ? { detail: input.detail.slice(0, DETAIL_MAX) } : {}),
    };
    line = JSON.stringify(record);
  } catch (e) {
    console.error(`audit: could not serialize the audit record: ${(e as Error).message}`);
    return;
  }
  try {
    const path = auditLogPath();
    // Operator-private: the log holds deployment forensics, not secrets, but
    // there is no reason for it to be world-readable.
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${line}\n`, { mode: 0o600 });
  } catch (e) {
    console.error(`audit: could not append to the audit log: ${(e as Error).message}`);
  }
  if (echoToStdout) {
    try {
      process.stdout.write(`${line}\n`);
    } catch (e) {
      console.error(`audit: could not echo the audit record: ${(e as Error).message}`);
    }
  }
}

/** Local username, or '(unknown)' if unavailable — never throws. Exported for
 * reuse by build/frontend-artifact provenance (`built-by`), so both audit
 * records and artifact metadata agree on "who". */
export function safeUsername(): string {
  try {
    return userInfo().username;
  } catch {
    return '(unknown)';
  }
}

function requireHome(): string {
  const home = homedir();
  if (!home) throw new Error('no home directory and UCT_AUDIT_DIR was not provided');
  return home;
}

/**
 * File: src/audit.ts
 * Purpose: Durable local audit trail for every mutating operation — one JSON
 *   line per deploy/migrate/rollback/prune run (who ran what, which digests,
 *   which revisions, outcome, failed stage). Written to ~/.uct/audit.log
 *   (UCT_AUDIT_DIR overrides the directory); echoed to stdout as JSON when
 *   configured for CI so the future GitHub Actions wrapper can capture it.
 *   Auditing must NEVER break the operation it records — write failures warn
 *   and continue.
 * Consumers: index.ts, commands/rollback.ts, commands/prune.ts.
 * Feature: UnitSync deploy control tower — deploy audit trail (UCT-5).
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DeployFailedStage } from './commands/deploy.js';

export interface AuditRecord {
  readonly timestamp: string;
  readonly env: string;
  readonly action: 'deploy' | 'migrate' | 'rollback' | 'prune';
  readonly ok: boolean;
  readonly failedStage?: DeployFailedStage;
  /** Immutable digest refs that were built/deployed, when applicable. */
  readonly images?: readonly string[];
  readonly preDeployLive?: string;
  readonly deployedTaskDef?: string;
  readonly rolledBackTo?: string;
  /** Free-text context (e.g. prune counts, rollback verification). */
  readonly detail?: string;
}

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

/** Append one record. Never throws — a failed audit write must not turn a
 * completed AWS mutation into a reported failure. */
export function recordAudit(record: AuditRecord): void {
  const line = JSON.stringify(record);
  try {
    const path = auditLogPath();
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${line}\n`);
  } catch (e) {
    console.error(`audit: could not append to the audit log: ${(e as Error).message}`);
  }
  if (echoToStdout) process.stdout.write(`${line}\n`);
}

function requireHome(): string {
  const home = process.env.HOME;
  if (!home) throw new Error('HOME is unset and UCT_AUDIT_DIR was not provided');
  return home;
}

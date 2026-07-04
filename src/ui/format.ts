/**
 * File: src/ui/format.ts
 * Purpose: Small shared display formatters used across commands.
 * Consumers: commands/deploy.ts, commands/rollback.ts, commands/status.ts,
 *   commands/dry-run.ts, ui/dashboard/snapshot-diff.ts,
 *   ui/dashboard/Dashboard.tsx.
 * Feature: UnitSync deploy control tower — display formatting.
 */

/** Trim a task-def ARN to `family:revision` for readable output. */
export function shortArn(arn: string): string {
  const i = arn.lastIndexOf('/');
  return i >= 0 ? arn.slice(i + 1) : arn;
}

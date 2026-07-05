/**
 * File: src/ui/format.ts
 * Purpose: Small shared display formatters and status predicates used across
 *   commands. The one-shot status view and the live dashboard consume the
 *   SAME words and predicates from here so the two views can never drift;
 *   only coloring stays per-view (picocolors vs Ink).
 * Consumers: commands/deploy.ts, commands/rollback.ts, commands/status.ts,
 *   commands/dry-run.ts, ui/theme.ts, ui/dashboard/snapshot-diff.ts,
 *   ui/dashboard/Dashboard.tsx.
 * Feature: UnitSync deploy control tower — display formatting.
 */

/** Trim a task-def ARN to `family:revision` for readable output. */
export function shortArn(arn: string): string {
  const i = arn.lastIndexOf('/');
  return i >= 0 ? arn.slice(i + 1) : arn;
}

/** THE counts-convergence predicate for every status view (one-shot glyph,
 * dashboard glyph, snapshot-diff flash/event kinds). Converged means running
 * has reached desired; during a rolling deploy running briefly EXCEEDS
 * desired (old + new tasks draining), which is still converged — warning
 * there would flag every healthy rollout. */
export function countsConverged(service: { readonly running: number; readonly desired: number }): boolean {
  return service.running >= service.desired;
}

/** Circuit-breaker wording shared by the one-shot view and the dashboard. */
export function breakerLabel(enabled: boolean): string {
  return enabled ? 'enabled' : 'disabled (INFRA-GAP-14)';
}

/** RDS instance-status predicate behind the status views' rds glyph. */
export function rdsAvailable(status: string): boolean {
  return status === 'available';
}

/** ECS container-health predicate behind the status views' task glyph. */
export function taskHealthy(health: string): boolean {
  return health === 'HEALTHY';
}

/** HTTP probe text (glyph + status word) shared by every probe view — the
 * one-shot status and deploy smoke lines (via theme.httpGlyph) and the
 * dashboard. status 0 means the probe never got a response. */
export function httpStatusText(result: { readonly ok: boolean; readonly status: number }): string {
  return result.ok ? `✓ ${result.status}` : `✗ ${result.status || 'unreachable'}`;
}

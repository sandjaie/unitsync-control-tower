/**
 * File: cli/src/ui/format.ts
 * Purpose: Small shared display formatters and status predicates used across
 *   commands. The one-shot status view and the live dashboard consume the
 *   SAME words and predicates from here so the two views can never drift;
 *   only coloring stays per-view (picocolors vs Ink). Shared ARN/HTTP text
 *   comes from backend/src/format.ts.
 * Consumers: cli/src/commands/rollback.ts, cli/src/commands/status.ts, cli/src/ui/dashboard/DashboardBody.tsx, cli/src/ui/dashboard/snapshot-diff.ts, cli/src/ui/theme.ts
 * Feature: UnitSync deploy control tower — display formatting.
 */

export { shortArn, httpStatusText } from '../../../backend/src/format.js';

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

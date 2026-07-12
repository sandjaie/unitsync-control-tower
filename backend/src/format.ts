/**
 * File: backend/src/format.ts
 * Purpose: UI-neutral formatting shared by backend progress and interface adapters.
 * Consumers: backend/src/commands/deploy-stages.ts, backend/src/control-tower.ts, cli/src/commands/dry-run.ts, cli/src/ui/format.ts
 * Feature: UnitSync control tower shared backend.
 */

export function shortArn(arn: string): string {
  const index = arn.lastIndexOf('/');
  return index >= 0 ? arn.slice(index + 1) : arn;
}

export function httpStatusText(result: { readonly ok: boolean; readonly status: number }): string {
  return result.ok ? `✓ ${result.status}` : `✗ ${result.status || 'unreachable'}`;
}

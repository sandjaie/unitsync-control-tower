/**
 * File: backend/src/format.ts
 * Purpose: UI-neutral formatting shared by backend progress and interface adapters.
 * Consumers: backend/src/commands/deploy.ts, cli/src/commands/dry-run.ts
 * Feature: UnitSync control tower shared backend.
 */

export function shortArn(arn: string): string {
  const index = arn.lastIndexOf('/');
  return index >= 0 ? arn.slice(index + 1) : arn;
}

export function httpStatusText(result: { readonly ok: boolean; readonly status: number }): string {
  return result.ok ? `✓ ${result.status}` : `✗ ${result.status || 'unreachable'}`;
}

export function relativeAge(isoStart: string, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - new Date(isoStart).getTime()) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

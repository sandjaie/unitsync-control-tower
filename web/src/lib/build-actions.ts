/**
 * File: web/src/lib/build-actions.ts
 * Purpose: Shared predicates for web build operation runs.
 * Consumers: web/src/components/latest-build.tsx, web/src/components/build-history.tsx, tests/build-actions.test.ts
 * Feature: UnitSync control tower history page.
 */

export function isBuildAction(action: string): boolean {
  return action === "build" || action.startsWith("build-");
}

export function filterBuildRuns<T extends { readonly action: string }>(runs: readonly T[]): T[] {
  return runs.filter((run) => isBuildAction(run.action));
}

export function latestBuildRun<T extends { readonly action: string }>(runs: readonly T[]): T | null {
  return filterBuildRuns(runs)[0] ?? null;
}

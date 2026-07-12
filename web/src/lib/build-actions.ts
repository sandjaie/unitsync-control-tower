/**
 * File: web/src/lib/build-actions.ts
 * Purpose: Shared predicates for web build operation runs.
 * Consumers: web/src/components/latest-build.tsx, web/src/components/build-history.tsx, tests/build-actions.test.ts
 * Feature: UnitSync control tower history page.
 */

export function isBuildAction(action: string): boolean {
  return action === "build" || action.startsWith("build-");
}

export function buildActionLabel(action: string): string {
  if (action === "build") return "Backend release pair";
  if (action === "build-cac") return "Community Admin artifact";
  if (action === "build-platform") return "Platform Admin artifact";
  return action.replaceAll("-", " ");
}

export function filterBuildRuns<T extends { readonly action: string }>(runs: readonly T[]): T[] {
  return runs.filter((run) => isBuildAction(run.action));
}

export function latestBuildRun<T extends { readonly action: string }>(runs: readonly T[]): T | null {
  return filterBuildRuns(runs)[0] ?? null;
}

export function resolveLatestBuildSelection<T extends { readonly action: string; readonly id: string }>(
  runs: readonly T[],
  selected: T | null,
): T | null {
  const latest = latestBuildRun(runs);
  if (!latest || selected?.id === latest.id) return selected ?? latest;
  if (!selected || !isBuildAction(selected.action)) return latest;
  return runs.some((run) => run.id === selected.id) ? latest : selected;
}

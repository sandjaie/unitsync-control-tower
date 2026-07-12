/**
 * File: web/src/lib/overview-status.ts
 * Purpose: Pure severity and display derivations for the overview dashboard.
 * Consumers: web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-metrics.tsx, tests/overview-status.test.ts
 * Feature: UnitSync control tower overview.
 */

export type StatusTone = "ok" | "warn" | "fail";

export function ecsServiceTone(service: {
  readonly running: number;
  readonly desired: number;
  readonly pending: number;
  readonly rollout: string;
} | null | undefined): StatusTone {
  if (!service) return "warn";
  const rollout = service.rollout.toUpperCase();
  if (rollout.includes("FAIL") || rollout === "STOPPED") return "fail";
  if (service.running !== service.desired || service.pending > 0 || rollout === "IN_PROGRESS") {
    return "warn";
  }
  return "ok";
}

export function probesTone(health: { readonly ok: boolean; readonly results: readonly { ok: boolean }[] } | null | undefined): StatusTone {
  if (!health?.results.length) return "warn";
  return health.ok ? "ok" : "fail";
}

export function failingProbePaths(results: readonly { readonly path: string; readonly ok: boolean }[]): string[] {
  return results.filter((result) => !result.ok).map((result) => (result.path.startsWith("/") ? result.path : `/${result.path}`));
}

export function latestOperationTone(ok: boolean | undefined): StatusTone {
  if (ok === undefined) return "warn";
  return ok ? "ok" : "fail";
}

export function taskMatchesDeployed(taskDigest: string | null | undefined, deployedDigest: string | null | undefined): boolean {
  return Boolean(taskDigest && deployedDigest && taskDigest === deployedDigest);
}

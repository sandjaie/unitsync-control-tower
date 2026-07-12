/**
 * File: web/src/lib/overview-status.ts
 * Purpose: Pure severity and display derivations for the overview dashboard.
 * Consumers: web/src/components/overview/metric-card.tsx, web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-latest-operation.tsx, web/src/components/overview/overview-metrics.tsx, web/src/components/status-badge.tsx, tests/overview-status.test.ts
 * Feature: UnitSync control tower overview.
 */

export type StatusTone = "ok" | "warn" | "fail";

export type TaskImageRelation = "match" | "mismatch" | "unknown";

export const STATUS_TONE_MARK: Record<StatusTone, { className: string; label: string }> = {
  ok: { className: "rounded-full bg-emerald-400", label: "healthy" },
  warn: { className: "rotate-45 rounded-[1px] bg-amber-400", label: "needs attention" },
  fail: { className: "rounded-full bg-red-400", label: "failed" },
};

export function resolveStatusTone(tone?: StatusTone, ok?: boolean): StatusTone {
  if (tone) return tone;
  if (ok === false) return "fail";
  return "ok";
}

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

export function probesTone(health: {
  readonly ok: boolean;
  readonly results: readonly { readonly ok: boolean; readonly path?: string }[];
} | null | undefined): StatusTone {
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

export function taskImageRelation(
  taskDigest: string | null | undefined,
  deployedDigest: string | null | undefined,
): TaskImageRelation {
  if (!taskDigest || !deployedDigest) return "unknown";
  return taskDigest === deployedDigest ? "match" : "mismatch";
}

export function taskMatchesDeployed(taskDigest: string | null | undefined, deployedDigest: string | null | undefined): boolean {
  return taskImageRelation(taskDigest, deployedDigest) === "match";
}

export function shouldPauseOverviewRefresh(input: {
  readonly hidden: boolean;
  readonly runs: readonly { readonly status?: string }[];
}): boolean {
  if (input.hidden) return true;
  return input.runs.some((run) => run.status === "running");
}

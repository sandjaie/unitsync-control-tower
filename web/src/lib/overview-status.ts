/**
 * File: web/src/lib/overview-status.ts
 * Purpose: Pure severity and display derivations for the overview dashboard.
 * Consumers: web/src/components/build-history.tsx, web/src/components/latest-build.tsx, web/src/components/overview/metric-card.tsx, web/src/components/overview/overview-auto-refresh.tsx, web/src/components/overview/overview-dashboard.tsx, web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-latest-operation.tsx, web/src/components/overview/overview-metrics.tsx, web/src/components/status-badge.tsx, tests/overview-status.test.ts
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

/** Map web-run / build status strings to three-tier tones (running is warn, not fail). */
export function operationRunTone(status: string): StatusTone {
  if (status === "succeeded") return "ok";
  if (status === "running") return "warn";
  return "fail";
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

export function imageConvergence(tasks: readonly { readonly containerImageDigest?: string | null }[], deployedDigest: string | null | undefined): {
  readonly tone: StatusTone;
  readonly label: string;
} {
  if (!deployedDigest || tasks.length === 0) {
    return { tone: "warn", label: "Not verified" };
  }
  const relations = tasks.map((task) => taskImageRelation(task.containerImageDigest, deployedDigest));
  if (relations.every((relation) => relation === "match")) {
    return { tone: "ok", label: "Tasks match" };
  }
  if (relations.some((relation) => relation === "mismatch")) {
    return { tone: "warn", label: "Tasks diverge" };
  }
  return { tone: "warn", label: "Not verified" };
}

export function shouldPauseOverviewRefresh(input: {
  readonly hidden: boolean;
  readonly runs: readonly { readonly status?: string }[];
}): boolean {
  if (input.hidden) return true;
  return input.runs.some((run) => run.status === "running");
}

/**
 * File: web/src/components/overview/overview-metrics.tsx
 * Purpose: Metric-card row for ECS, probes, live versions, and latest operation.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { MetricCard } from "@/components/overview/metric-card";
import type { loadOverview } from "@/lib/control-tower";
import { formatRelativeAge, frontendAppLabel } from "@/lib/overview-format";
import {
  ecsServiceTone,
  failingProbePaths,
  latestOperationTone,
  probesTone,
} from "@/lib/overview-status";

type OverviewStatus = Awaited<ReturnType<typeof loadOverview>>["status"];
type LatestAudit = Awaited<ReturnType<typeof loadOverview>>["latestAudit"];

export function OverviewMetrics({
  status,
  latestAudit,
}: {
  status: OverviewStatus;
  latestAudit: LatestAudit;
}) {
  const service = status?.service;
  const healthyProbes = status?.health.results.filter((probe) => probe.ok).length ?? 0;
  const totalProbes = status?.health.results.length ?? 0;
  const failing = status ? failingProbePaths(status.health.results) : [];
  const backendVersion = status?.image?.tag ?? null;
  const frontends = status?.frontends ?? [];
  const hasAnyVersion = Boolean(backendVersion) || frontends.some((row) => row.version);
  const versionsTone = hasAnyVersion ? "ok" : "warn";

  return (
    <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      <MetricCard
        label="ECS service"
        href="/resources"
        value={service ? `${service.running}/${service.desired}` : "—"}
        detail={service ? `${service.rollout.toLowerCase()} rollout` : "Awaiting AWS session"}
        tone={ecsServiceTone(service)}
      />
      <MetricCard
        label="HTTP probes"
        href="/health"
        value={totalProbes ? `${healthyProbes}/${totalProbes}` : "—"}
        detail={
          !totalProbes
            ? "No probe data"
            : failing.length
              ? `Failing: ${failing.join(", ")}`
              : "All endpoints healthy"
        }
        tone={probesTone(status?.health)}
      />
      <MetricCard
        label="Versions"
        href="/deploy"
        tone={versionsTone}
        mono
        value={
          <div className="flex flex-col gap-0.5 text-left text-sm font-medium normal-case">
            <VersionLine label="Backend" value={backendVersion ?? "—"} muted={!backendVersion} />
            {(["cac", "platform"] as const).map((key) => {
              const frontend = frontends.find((row) => row.key === key);
              return (
                <VersionLine
                  key={key}
                  label={frontendAppLabel(key)}
                  value={frontend?.version ?? "Not stamped"}
                  muted={!frontend?.version}
                />
              );
            })}
            {!frontends.length ? (
              <span className="text-xs font-normal text-muted-foreground">No frontend stamps</span>
            ) : null}
          </div>
        }
        detail="Live backend + frontend identity"
      />
      <MetricCard
        label="Latest operation"
        href="/history"
        value={latestAudit?.action ?? "—"}
        detail={
          latestAudit
            ? `${latestAudit.ok ? "Succeeded" : "Failed"} · ${formatRelativeAge(latestAudit.timestamp)}`
            : "No operations yet"
        }
        tone={latestOperationTone(latestAudit?.ok)}
      />
    </section>
  );
}

function VersionLine({
  label,
  value,
  muted = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly muted?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="w-14 shrink-0 text-[10px] font-normal uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </span>
      <span className={`truncate text-xs font-normal ${muted ? "text-muted-foreground" : "text-foreground"}`} title={value}>
        {value}
      </span>
    </div>
  );
}

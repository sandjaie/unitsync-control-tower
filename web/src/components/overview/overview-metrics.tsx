/**
 * File: web/src/components/overview/overview-metrics.tsx
 * Purpose: Metric-card row for ECS, probes, PostgreSQL, and live image identity.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { Database, GitCommitHorizontal, Server, ShieldCheck } from "lucide-react";

import { MetricCard } from "@/components/overview/metric-card";
import type { loadOverview } from "@/lib/control-tower";
import { shortDigest } from "@/lib/overview-format";

type OverviewStatus = Awaited<ReturnType<typeof loadOverview>>["status"];

export function OverviewMetrics({ status, imageConverged }: { status: OverviewStatus; imageConverged: boolean }) {
  const service = status?.service;
  const healthyProbes = status?.health.results.filter((probe) => probe.ok).length ?? 0;
  const totalProbes = status?.health.results.length ?? 0;

  return (
    <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <MetricCard
        icon={Server}
        label="ECS service"
        value={service ? `${service.running}/${service.desired}` : "—"}
        detail={service ? `${service.rollout.toLowerCase()} rollout` : "Awaiting AWS session"}
        ok={Boolean(service && service.running === service.desired)}
      />
      <MetricCard
        icon={ShieldCheck}
        label="HTTP probes"
        value={totalProbes ? `${healthyProbes}/${totalProbes}` : "—"}
        detail={status?.health.ok ? "All endpoints healthy" : "Health attention required"}
        ok={Boolean(status?.health.ok)}
      />
      <MetricCard
        icon={Database}
        label="PostgreSQL"
        value={status?.rds.status ?? "—"}
        detail={status?.rds.endpoint ?? "No live status"}
        ok={status?.rds.status === "available"}
      />
      <MetricCard
        icon={GitCommitHorizontal}
        label="Live revision"
        value={status?.image?.sha?.slice(0, 7) ?? shortDigest(status?.image?.digest)}
        detail={imageConverged ? "All running tasks match" : (status?.image?.tag ?? "Image identity unavailable")}
        ok={imageConverged}
        mono
      />
    </section>
  );
}

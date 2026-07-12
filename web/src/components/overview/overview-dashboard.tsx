/**
 * File: web/src/components/overview/overview-dashboard.tsx
 * Purpose: Full live status dashboard rendered from loaded overview data.
 * Consumers: web/src/app/page.tsx
 * Feature: UnitSync control tower overview.
 */

import { TriangleAlert } from "lucide-react";

import { OverviewEcsRuntime } from "@/components/overview/overview-ecs-runtime";
import { OverviewFrontends } from "@/components/overview/overview-frontends";
import { OverviewHeader } from "@/components/overview/overview-header";
import { OverviewLatestOperation } from "@/components/overview/overview-latest-operation";
import { OverviewMetrics } from "@/components/overview/overview-metrics";
import { OverviewServiceConfig } from "@/components/overview/overview-service-config";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { loadOverview } from "@/lib/control-tower";
import { formatDate } from "@/lib/overview-format";

type OverviewDashboardProps = Awaited<ReturnType<typeof loadOverview>>;

export function OverviewDashboard({ environment, status, error, latestAudit }: OverviewDashboardProps) {
  const imageConverged = Boolean(
    status?.image?.digest &&
    status.tasks.length > 0 &&
    status.tasks.every((task) => task.containerImageDigest === status.image?.digest),
  );

  return (
    <div className="flex flex-col gap-6">
      <OverviewHeader />

      {error ? (
        <Alert variant="destructive" className="border-amber-500/25 bg-amber-500/5 text-foreground">
          <TriangleAlert className="size-4 text-amber-400" />
          <AlertTitle>Live AWS data is unavailable</AlertTitle>
          <AlertDescription className="text-muted-foreground">
            {error} Run <code className="font-mono text-foreground">aws sso login --profile {environment.profile}</code>,
            then refresh.
          </AlertDescription>
        </Alert>
      ) : null}

      <OverviewMetrics status={status} imageConverged={imageConverged} />

      <section className="grid gap-4 xl:grid-cols-[1.7fr_1fr]">
        <OverviewEcsRuntime status={status} imageConverged={imageConverged} />
        <OverviewServiceConfig environment={environment} status={status} />
      </section>

      <section className="grid gap-4 xl:grid-cols-[1fr_1.5fr]">
        <OverviewLatestOperation latestAudit={latestAudit} />
        <OverviewFrontends status={status} />
      </section>

      <p className="text-right font-mono text-[11px] text-muted-foreground">
        Snapshot {status ? formatDate(status.fetchedAt) : "unavailable"} · {environment.region}
      </p>
    </div>
  );
}

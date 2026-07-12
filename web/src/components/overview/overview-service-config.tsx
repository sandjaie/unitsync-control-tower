/**
 * File: web/src/components/overview/overview-service-config.tsx
 * Purpose: Service configuration card for ECS resource identifiers and runtime
 *   settings in the overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { EcsFact } from "@/components/overview/ecs-fact";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { loadOverview } from "@/lib/control-tower";
import { dockerImageName, dockerImageRef, formatResources, shortResource } from "@/lib/overview-format";

type OverviewData = Awaited<ReturnType<typeof loadOverview>>;

export function OverviewServiceConfig({
  environment,
  status,
}: {
  readonly environment: OverviewData["environment"];
  readonly status: OverviewData["status"];
}) {
  const service = status?.service;
  const firstTask = status?.tasks[0];
  const backendImage = dockerImageName(status?.image?.ref, status?.image?.tag);
  const ecrRef = dockerImageRef(status?.image?.ref, status?.image?.tag);

  return (
    <Card className="border-border/70 bg-card/70">
      <CardHeader>
        <CardTitle>Service configuration</CardTitle>
        <CardDescription>The ECS resources behind this snapshot</CardDescription>
      </CardHeader>
      <CardContent className="divide-y divide-border/60">
        <EcsFact label="Cluster" value={environment.ecs.cluster} copyable />
        <EcsFact label="Service" value={environment.ecs.service} copyable />
        <EcsFact label="Task definition" value={shortResource(service?.taskDef)} copyValue={service?.taskDef} copyable={Boolean(service?.taskDef)} />
        <EcsFact label="Container" value={environment.ecs.backendContainer} />
        <EcsFact label="Backend image" value={backendImage} copyable={backendImage !== "—"} />
        <EcsFact label="ECR image reference" value={ecrRef} copyable={ecrRef !== "—"} />
        <EcsFact
          label="Compute"
          value={formatResources(firstTask?.cpu ?? environment.ecs.taskCpu, firstTask?.memory ?? environment.ecs.taskMemory)}
        />
        <EcsFact
          label="Circuit breaker"
          value={service?.circuitBreakerEnabled ? "Enabled" : "Disabled"}
          ok={service?.circuitBreakerEnabled}
        />
        <EcsFact
          label="PostgreSQL"
          value={status?.rds.status ?? "—"}
          ok={status?.rds.status === "available"}
        />
        {status?.rds.endpoint ? (
          <EcsFact label="RDS endpoint" value={status.rds.endpoint} copyable />
        ) : null}
      </CardContent>
    </Card>
  );
}

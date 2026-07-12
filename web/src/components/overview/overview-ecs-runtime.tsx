/**
 * File: web/src/components/overview/overview-ecs-runtime.tsx
 * Purpose: ECS runtime section for deployed image convergence, desired capacity,
 *   and live task details.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { Container } from "lucide-react";

import { TaskFact } from "@/components/overview/task-fact";
import { StatusBadge } from "@/components/status-badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { loadOverview } from "@/lib/control-tower";
import {
  dockerImageName,
  formatResources,
  formatTime,
  imageRepository,
  shortResource,
} from "@/lib/overview-format";

type OverviewStatus = Awaited<ReturnType<typeof loadOverview>>["status"];
type RuntimeTask = NonNullable<OverviewStatus>["tasks"][number];

export function OverviewEcsRuntime({
  status,
  imageConverged,
}: {
  readonly status: OverviewStatus;
  readonly imageConverged: boolean;
}) {
  const service = status?.service;
  const runningPercent = service?.desired
    ? Math.min(100, (service.running / service.desired) * 100)
    : 0;

  return (
    <Card className="overflow-hidden border-border/70 bg-card/70">
      <CardHeader className="border-b border-border/60">
        <div className="flex items-center justify-between gap-4">
          <div>
            <CardTitle>ECS runtime</CardTitle>
            <CardDescription>Service intent compared with containers actually running</CardDescription>
          </div>
          <StatusBadge ok={Boolean(service && service.running === service.desired)}>
            {service?.status ?? "Unavailable"}
          </StatusBadge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5 pt-6">
        <DeployedImage status={status} imageConverged={imageConverged} />
        <DesiredCapacity status={status} runningPercent={runningPercent} />
        <TaskList tasks={status?.tasks ?? []} />
      </CardContent>
    </Card>
  );
}

function DeployedImage({ status, imageConverged }: { readonly status: OverviewStatus; readonly imageConverged: boolean }) {
  return (
    <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] p-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-emerald-400">
            <Container className="size-3.5" /> Deployed image
          </div>
          <p className="truncate font-mono text-sm font-medium" title={status?.image?.ref}>
            {dockerImageName(status?.image?.ref, status?.image?.tag)}
          </p>
          <p className="mt-1 break-all font-mono text-[11px] leading-5 text-muted-foreground">
            {status?.image?.digest ?? "No task-definition digest available"}
          </p>
        </div>
        <StatusBadge ok={imageConverged}>
          {imageConverged ? "Tasks match" : "Not verified"}
        </StatusBadge>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t border-emerald-500/10 pt-3 text-xs text-muted-foreground">
        <span>Tag <strong className="font-mono font-normal text-foreground">{status?.image?.tag ?? "—"}</strong></span>
        <span>Source <strong className="font-mono font-normal text-foreground">{status?.image?.sha?.slice(0, 7) ?? "—"}</strong></span>
      </div>
    </div>
  );
}

function DesiredCapacity({ status, runningPercent }: { readonly status: OverviewStatus; readonly runningPercent: number }) {
  const service = status?.service;
  return (
    <div>
      <div className="mb-2 flex justify-between text-xs text-muted-foreground">
        <span>Desired capacity</span>
        <span className="font-mono text-foreground">
          {service ? `${service.running} running · ${service.pending} pending` : "—"}
        </span>
      </div>
      <Progress value={runningPercent} className="h-1.5" />
    </div>
  );
}

function TaskList({ tasks }: { readonly tasks: RuntimeTask[] }) {
  return (
    <div className="flex flex-col gap-3">
      {tasks.length ? tasks.map((task) => <RuntimeTaskCard key={task.taskArn} task={task} />) : <EmptyTaskList />}
    </div>
  );
}

function RuntimeTaskCard({ task }: { readonly task: RuntimeTask }) {
  return (
    <div className="rounded-lg border border-border/70 bg-background/25 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs font-medium" title={task.taskArn}>
            {shortResource(task.taskArn)}
          </p>
          <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={task.taskDef}>
            {shortResource(task.taskDef)}
          </p>
        </div>
        <StatusBadge ok={task.health === "HEALTHY"}>{task.health}</StatusBadge>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border/50 pt-3 text-xs sm:grid-cols-3">
        <TaskFact label="Placement" value={`${task.launchType ?? "—"} · ${task.availabilityZone ?? "—"}`} />
        <TaskFact label="Resources" value={formatResources(task.cpu, task.memory)} />
        <TaskFact label="Started" value={formatTime(task.startedAt)} />
      </div>
      <div className="mt-4 rounded-md border border-border/60 bg-background/45 p-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Running image</p>
          <p className="text-[10px] text-muted-foreground">
            {task.lastStatus} · container {task.containerStatus ?? "—"}
          </p>
        </div>
        <p className="mt-2 truncate font-mono text-xs" title={task.containerImage}>
          {imageRepository(task.containerImage)}
        </p>
        <p className="mt-1 break-all font-mono text-[10px] leading-4 text-muted-foreground">
          {task.containerImageDigest ?? "Digest unavailable"}
        </p>
      </div>
    </div>
  );
}

function EmptyTaskList() {
  return (
    <div className="rounded-lg border border-dashed border-border/70 py-10 text-center text-sm text-muted-foreground">
      No runtime task data available.
    </div>
  );
}

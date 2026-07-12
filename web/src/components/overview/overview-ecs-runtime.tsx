/**
 * File: web/src/components/overview/overview-ecs-runtime.tsx
 * Purpose: ECS runtime section for deployed image identity, desired capacity,
 *   and live task details without repeating digests when converged.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { Container } from "lucide-react";

import { CopyValue } from "@/components/copy-value";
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
  formatResources,
  formatTime,
  imageRepository,
  imageShortCommit,
  shortDigest,
  shortResource,
} from "@/lib/overview-format";
import { ecsServiceTone, taskImageRelation } from "@/lib/overview-status";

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
          <StatusBadge tone={ecsServiceTone(service)}>
            {service?.status ?? "Unavailable"}
          </StatusBadge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5 pt-6">
        <DeployedImage status={status} imageConverged={imageConverged} />
        <DesiredCapacity status={status} runningPercent={runningPercent} />
        <TaskList tasks={status?.tasks ?? []} deployedDigest={status?.image?.digest} />
      </CardContent>
    </Card>
  );
}

function DeployedImage({ status, imageConverged }: { readonly status: OverviewStatus; readonly imageConverged: boolean }) {
  const tag = status?.image?.tag;
  const commit = imageShortCommit(status?.image);
  const digest = status?.image?.digest;
  const repo = imageRepository(status?.image?.ref);

  return (
    <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] p-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-emerald-400">
            <Container className="size-3.5" /> Deployed image
          </div>
          <p className="truncate font-mono text-sm font-medium" title={tag ?? undefined}>
            {tag ? (
              <>
                {tag}
                {commit !== "—" ? <span className="text-muted-foreground"> · {commit}</span> : null}
              </>
            ) : (
              commit
            )}
          </p>
          {digest ? (
            <div className="mt-1 text-xs text-muted-foreground">
              <CopyValue value={digest} display={shortDigest(digest)} className="max-w-full" />
            </div>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">No task-definition digest available</p>
          )}
          <p className="mt-1 truncate text-xs text-muted-foreground" title={status?.image?.ref}>
            {repo}
          </p>
        </div>
        <StatusBadge tone={imageConverged ? "ok" : "warn"}>
          {imageConverged ? "Tasks match" : "Not verified"}
        </StatusBadge>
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

function TaskList({
  tasks,
  deployedDigest,
}: {
  readonly tasks: RuntimeTask[];
  readonly deployedDigest?: string | null;
}) {
  return (
    <div className="flex flex-col gap-3">
      {tasks.length ? (
        tasks.map((task) => (
          <RuntimeTaskCard key={task.taskArn} task={task} deployedDigest={deployedDigest} />
        ))
      ) : (
        <EmptyTaskList />
      )}
    </div>
  );
}

function RuntimeTaskCard({
  task,
  deployedDigest,
}: {
  readonly task: RuntimeTask;
  readonly deployedDigest?: string | null;
}) {
  const relation = taskImageRelation(task.containerImageDigest, deployedDigest);
  const healthTone = task.health === "HEALTHY" ? "ok" : task.health === "UNHEALTHY" ? "fail" : "warn";

  return (
    <div className="rounded-lg border border-border/70 bg-background/25 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs font-medium" title={task.taskArn}>
            <CopyValue value={task.taskArn} display={shortResource(task.taskArn)} />
          </p>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={task.taskDef}>
            {shortResource(task.taskDef)}
          </p>
        </div>
        <StatusBadge tone={healthTone}>{task.health}</StatusBadge>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        {[
          `${task.launchType ?? "—"} · ${task.availabilityZone ?? "—"}`,
          formatResources(task.cpu, task.memory),
          `Started ${formatTime(task.startedAt)}`,
          `${task.lastStatus} · container ${task.containerStatus ?? "—"}`,
        ].join(" · ")}
      </p>
      <div className="mt-3 border-t border-border/50 pt-3 text-xs">
        {relation === "match" ? (
          <p className="text-muted-foreground">Image: matches deployed image</p>
        ) : relation === "mismatch" ? (
          <div className="flex flex-col gap-1">
            <p className="text-amber-400">Image: digest differs from deployed</p>
            {task.containerImageDigest ? (
              <CopyValue
                value={task.containerImageDigest}
                display={shortDigest(task.containerImageDigest)}
                className="text-muted-foreground"
              />
            ) : (
              <p className="text-muted-foreground">Digest unavailable</p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="text-muted-foreground">Image: not verified</p>
            {task.containerImageDigest ? (
              <CopyValue
                value={task.containerImageDigest}
                display={shortDigest(task.containerImageDigest)}
                className="text-muted-foreground"
              />
            ) : null}
          </div>
        )}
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

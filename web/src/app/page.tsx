import {
  Activity,
  Cloud,
  Container,
  Database,
  GitCommitHorizontal,
  Server,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";

import { RefreshButton } from "@/components/refresh-button";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { loadOverview } from "@/lib/control-tower";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const { environment, status, error, latestAudit } = await loadOverview();
  const service = status?.service;
  const healthyProbes = status?.health.results.filter((probe) => probe.ok).length ?? 0;
  const totalProbes = status?.health.results.length ?? 0;
  const runningPercent = service?.desired
    ? Math.min(100, (service.running / service.desired) * 100)
    : 0;
  const imageConverged = Boolean(
    status?.image?.digest &&
    status.tasks.length > 0 &&
    status.tasks.every((task) => task.containerImageDigest === status.image?.digest),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-emerald-400">
            <Activity className="size-3.5" /> Live operations
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Control overview</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            One view of ECS, health probes, data services, deployed frontends, and the latest release.
          </p>
        </div>
        <RefreshButton />
      </div>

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

      <section className="grid gap-4 xl:grid-cols-[1.7fr_1fr]">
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
          <CardContent className="space-y-5 pt-6">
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
            <div>
              <div className="mb-2 flex justify-between text-xs text-muted-foreground">
                <span>Desired capacity</span>
                <span className="font-mono text-foreground">
                  {service ? `${service.running} running · ${service.pending} pending` : "—"}
                </span>
              </div>
              <Progress value={runningPercent} className="h-1.5" />
            </div>
            <div className="space-y-3">
              {status?.tasks.length ? status.tasks.map((task) => (
                <div key={task.taskArn} className="rounded-lg border border-border/70 bg-background/25 p-4">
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
              )) : (
                <div className="rounded-lg border border-dashed border-border/70 py-10 text-center text-sm text-muted-foreground">
                  No runtime task data available.
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/70 bg-card/70">
          <CardHeader>
            <CardTitle>Service configuration</CardTitle>
            <CardDescription>The ECS resources behind this snapshot</CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border/60">
            <EcsFact label="Cluster" value={environment.ecs.cluster} />
            <EcsFact label="Service" value={environment.ecs.service} />
            <EcsFact label="Task definition" value={shortResource(service?.taskDef)} />
            <EcsFact label="Container" value={environment.ecs.backendContainer} />
            <EcsFact label="Backend image" value={dockerImageName(status?.image?.ref, status?.image?.tag)} />
            <EcsFact label="ECR image reference" value={dockerImageRef(status?.image?.ref, status?.image?.tag)} />
            <EcsFact
              label="Compute"
              value={formatResources(status?.tasks[0]?.cpu ?? environment.ecs.taskCpu, status?.tasks[0]?.memory ?? environment.ecs.taskMemory)}
            />
            <EcsFact
              label="Circuit breaker"
              value={service?.circuitBreakerEnabled ? "Enabled" : "Disabled"}
              ok={service?.circuitBreakerEnabled}
            />
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4 xl:grid-cols-[1fr_1.5fr]">
        <Card className="border-border/70 bg-card/70">
          <CardHeader>
            <CardTitle>Latest operation</CardTitle>
            <CardDescription>Local immutable audit trail</CardDescription>
          </CardHeader>
          <CardContent>
            {latestAudit ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-lg font-medium capitalize">{latestAudit.action}</p>
                    <p className="font-mono text-xs text-muted-foreground">{formatDate(latestAudit.timestamp)}</p>
                  </div>
                  <StatusBadge ok={latestAudit.ok}>{latestAudit.ok ? "Succeeded" : "Failed"}</StatusBadge>
                </div>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <AuditFact label="Operator" value={latestAudit.user} />
                  <AuditFact label="Environment" value={latestAudit.env} />
                  <AuditFact label="Source" value={latestAudit.sourceRefLabel ?? "—"} />
                  <AuditFact label="Commit" value={latestAudit.gitSha?.slice(0, 7) ?? "—"} mono />
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No audit records have been written on this machine.</p>
            )}
          </CardContent>
        </Card>

        <Card className="border-border/70 bg-card/70">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Cloud className="size-4 text-emerald-400" />
              <CardTitle>Frontend delivery</CardTitle>
            </div>
            <CardDescription>S3 identity stamps and CloudFront propagation</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            {status?.frontends.length ? (
              status.frontends.map((frontend) => (
                <div key={frontend.key} className="rounded-lg border border-border/70 bg-background/35 p-4">
                  <div className="mb-4 flex items-center justify-between">
                    <p className="font-medium capitalize">{frontend.key}</p>
                    <StatusBadge ok={!frontend.error && frontend.cloudfront.enabled !== false}>
                      {frontend.cloudfront.invalidating ? "Invalidating" : (frontend.cloudfront.status ?? "Unknown")}
                    </StatusBadge>
                  </div>
                  <p className="truncate font-mono text-xs text-foreground">{frontend.version ?? "Not stamped"}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {frontend.lastModified ? formatDate(frontend.lastModified) : "No deployment timestamp"}
                  </p>
                </div>
              ))
            ) : (
              <p className="col-span-2 text-sm text-muted-foreground">No frontend delivery data available.</p>
            )}
          </CardContent>
        </Card>
      </section>

      <p className="text-right font-mono text-[11px] text-muted-foreground">
        Snapshot {status ? formatDate(status.fetchedAt) : "unavailable"} · {environment.region}
      </p>
    </div>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
  ok,
  mono = false,
}: {
  icon: typeof Server;
  label: string;
  value: string;
  detail: string;
  ok: boolean;
  mono?: boolean;
}) {
  return (
    <Card className="border-border/70 bg-card/70">
      <CardContent className="pt-6">
        <div className="mb-5 flex items-center justify-between">
          <div className="rounded-md border border-border bg-background/50 p-2">
            <Icon className="size-4 text-muted-foreground" />
          </div>
          <span className={`size-2 rounded-full ${ok ? "bg-emerald-400 shadow-[0_0_12px_theme(colors.emerald.400)]" : "bg-amber-400"}`} />
        </div>
        <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
        <p className={`mt-2 text-2xl font-semibold ${mono ? "font-mono normal-case" : "capitalize"}`}>{value}</p>
        <p className="mt-1 truncate text-xs text-muted-foreground">{detail}</p>
      </CardContent>
    </Card>
  );
}

function AuditFact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-md border border-border/60 bg-background/30 p-3">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`mt-1 truncate ${mono ? "font-mono" : ""}`}>{value}</p>
    </div>
  );
}

function EcsFact({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-6 py-3 first:pt-0 last:pb-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex min-w-0 items-center gap-2">
        {ok !== undefined ? <span className={`size-1.5 shrink-0 rounded-full ${ok ? "bg-emerald-400" : "bg-amber-400"}`} /> : null}
        <p className="break-all text-right font-mono text-xs text-foreground">{value}</p>
      </div>
    </div>
  );
}

function TaskFact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-[0.1em] text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-[11px] text-foreground">{value}</p>
    </div>
  );
}

function shortResource(value?: string) {
  return value?.split("/").at(-1) ?? "—";
}

function imageRepository(value?: string) {
  return value?.split("@")[0]?.split("/").at(-1) ?? "—";
}

function dockerImageName(ref?: string, tag?: string | null) {
  const repository = imageRepository(ref);
  return tag ? `${repository}:${tag}` : repository;
}

function dockerImageRef(ref?: string, tag?: string | null) {
  if (!ref) return "—";
  const repository = ref.split("@")[0];
  return tag ? `${repository}:${tag}` : ref;
}

function shortDigest(value?: string | null) {
  return value ? `${value.slice(0, 19)}…` : "—";
}

function formatResources(cpu?: string, memory?: string) {
  const cpuUnits = Number(cpu);
  const memoryMib = Number(memory);
  const cpuLabel = Number.isFinite(cpuUnits) ? `${cpuUnits / 1024} vCPU` : (cpu ?? "— CPU");
  const memoryLabel = Number.isFinite(memoryMib) ? `${memoryMib / 1024} GiB` : (memory ?? "— memory");
  return `${cpuLabel} · ${memoryLabel}`;
}

function formatTime(value?: string) {
  return value ? new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "—";
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

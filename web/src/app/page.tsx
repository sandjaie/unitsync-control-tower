import {
  Activity,
  CheckCircle2,
  Cloud,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { loadOverview } from "@/lib/control-tower";

export const dynamic = "force-dynamic";

const gates = ["Preflight", "Build", "Migrate", "Register", "Roll", "Smoke"];

export default async function OverviewPage() {
  const { environment, status, error, latestAudit } = await loadOverview();
  const service = status?.service;
  const healthyProbes = status?.health.results.filter((probe) => probe.ok).length ?? 0;
  const totalProbes = status?.health.results.length ?? 0;
  const runningPercent = service?.desired
    ? Math.min(100, (service.running / service.desired) * 100)
    : 0;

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
          value={status?.image?.sha.slice(0, 7) ?? "—"}
          detail={status?.image?.tag ?? "No deploy tag resolved"}
          ok={Boolean(status?.image)}
          mono
        />
      </section>

      <section className="grid gap-4 xl:grid-cols-[1.5fr_1fr]">
        <Card className="overflow-hidden border-border/70 bg-card/70">
          <CardHeader className="border-b border-border/60">
            <div className="flex items-center justify-between gap-4">
              <div>
                <CardTitle>Runtime</CardTitle>
                <CardDescription>ECS convergence and current task health</CardDescription>
              </div>
              <StatusBadge ok={Boolean(service && service.running === service.desired)}>
                {service?.status ?? "Unavailable"}
              </StatusBadge>
            </div>
          </CardHeader>
          <CardContent className="space-y-5 pt-6">
            <div>
              <div className="mb-2 flex justify-between text-xs text-muted-foreground">
                <span>Desired capacity</span>
                <span className="font-mono text-foreground">
                  {service ? `${service.running} running · ${service.pending} pending` : "—"}
                </span>
              </div>
              <Progress value={runningPercent} className="h-1.5" />
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Task</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Health</TableHead>
                  <TableHead className="text-right">Started</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {status?.tasks.length ? (
                  status.tasks.map((task) => (
                    <TableRow key={task.taskArn}>
                      <TableCell className="max-w-48 truncate font-mono text-xs">
                        {task.taskArn.split("/").at(-1)}
                      </TableCell>
                      <TableCell>{task.lastStatus}</TableCell>
                      <TableCell>
                        <StatusBadge ok={task.health === "HEALTHY"}>{task.health}</StatusBadge>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">
                        {formatTime(task.startedAt)}
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={4} className="h-24 text-center text-muted-foreground">
                      No runtime task data available.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card className="border-border/70 bg-card/70">
          <CardHeader>
            <CardTitle>Release gates</CardTitle>
            <CardDescription>The immutable backend deployment path</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="relative space-y-0">
              {gates.map((gate, index) => (
                <div key={gate} className="relative flex gap-3 pb-5 last:pb-0">
                  {index < gates.length - 1 ? (
                    <div className="absolute left-[7px] top-4 h-full w-px bg-border" />
                  ) : null}
                  <CheckCircle2 className="relative z-10 mt-0.5 size-4 shrink-0 text-emerald-400" />
                  <div>
                    <p className="text-sm font-medium">{gate}</p>
                    <p className="text-xs text-muted-foreground">{gateDetail(gate)}</p>
                  </div>
                </div>
              ))}
            </div>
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
        <p className={`mt-2 text-2xl font-semibold capitalize ${mono ? "font-mono" : ""}`}>{value}</p>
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

function formatTime(value?: string) {
  return value ? new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "—";
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function gateDetail(gate: string) {
  return {
    Preflight: "Account, migrations, secrets",
    Build: "Immutable amd64 image digest",
    Migrate: "Forward-only database gate",
    Register: "Complete task definition",
    Roll: "Circuit-breaker protected",
    Smoke: "/healthz and /readyz",
  }[gate];
}

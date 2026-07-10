import type { Metadata } from "next";
import { CheckCircle2, HeartPulse, TriangleAlert, XCircle } from "lucide-react";

import { RefreshButton } from "@/components/refresh-button";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { loadDoctor } from "@/lib/control-tower";

export const metadata: Metadata = { title: "Doctor" };
export const dynamic = "force-dynamic";

export default async function HealthPage() {
  const { report, error, profile } = await loadDoctor();
  const passed = report?.checks.filter((check) => check.ok).length ?? 0;
  const total = report?.checks.length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeading />
      {error ? (
        <Alert variant="destructive" className="border-amber-500/25 bg-amber-500/5 text-foreground">
          <TriangleAlert className="size-4 text-amber-400" />
          <AlertTitle>Doctor could not complete</AlertTitle>
          <AlertDescription>{error} Try <code className="font-mono">aws sso login --profile {profile}</code>.</AlertDescription>
        </Alert>
      ) : null}
      <Card className="border-border/70 bg-card/70">
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Preflight readiness</CardTitle>
              <CardDescription>Credential, infrastructure, service, and health checks</CardDescription>
            </div>
            <StatusBadge ok={Boolean(report?.ok)}>{report?.ok ? "Ready" : "Attention"}</StatusBadge>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div>
            <div className="mb-2 flex justify-between text-sm">
              <span className="text-muted-foreground">Checks passed</span>
              <span className="font-mono">{passed}/{total}</span>
            </div>
            <Progress value={total ? (passed / total) * 100 : 0} className="h-2" />
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {report?.checks.map((check) => (
              <div key={check.name} className="flex gap-3 rounded-lg border border-border/60 bg-background/30 p-4">
                {check.ok ? (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="mt-0.5 size-4 shrink-0 text-amber-400" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium">{check.name}</p>
                  <p className="mt-1 break-words font-mono text-xs leading-relaxed text-muted-foreground">{check.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function PageHeading() {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-emerald-400">
          <HeartPulse className="size-3.5" /> Deployment readiness
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Doctor</h1>
        <p className="mt-1 text-sm text-muted-foreground">The same preflight report used by the UCT CLI.</p>
      </div>
      <RefreshButton />
    </div>
  );
}

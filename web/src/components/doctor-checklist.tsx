"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, LoaderCircle, MinusCircle, TriangleAlert, XCircle } from "lucide-react";

import { RefreshButton } from "@/components/refresh-button";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";

type RowStatus = "pending" | "ok" | "fail" | "skipped";

interface CheckRow {
  readonly name: string;
  status: RowStatus;
  detail: string;
}

type StreamEvent =
  | { type: "check"; name: string; ok: boolean; detail: string }
  | { type: "done"; ok: boolean; env: string; error?: string };

function pendingRows(checkNames: readonly string[]): CheckRow[] {
  return checkNames.map((name) => ({ name, status: "pending" as const, detail: "Waiting…" }));
}

export function DoctorChecklist({
  checkNames,
  profile,
}: {
  checkNames: readonly string[];
  profile: string;
}) {
  const [generation, setGeneration] = useState(0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-emerald-400">
            Deployment readiness
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Doctor</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live preflight stream — credentials first, then remaining checks in parallel.
          </p>
        </div>
        <RefreshButton onClick={() => setGeneration((value) => value + 1)} />
      </div>
      <DoctorChecklistStream key={generation} checkNames={checkNames} profile={profile} />
    </div>
  );
}

function DoctorChecklistStream({
  checkNames,
  profile,
}: {
  checkNames: readonly string[];
  profile: string;
}) {
  const [rows, setRows] = useState<CheckRow[]>(() => pendingRows(checkNames));
  const [error, setError] = useState<string | null>(null);
  const [doneOk, setDoneOk] = useState<boolean | null>(null);
  const [running, setRunning] = useState(true);

  useEffect(() => {
    const controller = new AbortController();

    void (async () => {
      try {
        const response = await fetch("/api/doctor", { cache: "no-store", signal: controller.signal });
        if (!response.ok || !response.body) {
          throw new Error(`Doctor stream failed (${response.status}).`);
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            applyEvent(JSON.parse(line) as StreamEvent);
          }
        }
        if (buffer.trim()) applyEvent(JSON.parse(buffer) as StreamEvent);
      } catch (loadError) {
        if ((loadError as Error).name === "AbortError") return;
        setError(loadError instanceof Error ? loadError.message : String(loadError));
        setDoneOk(false);
        setRows((current) =>
          current.map((row) => (row.status === "pending" ? { ...row, status: "skipped", detail: "Skipped" } : row)),
        );
      } finally {
        if (!controller.signal.aborted) setRunning(false);
      }
    })();

    function applyEvent(event: StreamEvent) {
      if (event.type === "check") {
        setRows((current) =>
          current.map((row) =>
            row.name === event.name
              ? { ...row, status: event.ok ? "ok" : "fail", detail: event.detail }
              : row,
          ),
        );
        return;
      }
      if (event.type === "done") {
        setDoneOk(event.ok);
        if (event.error) setError(event.error);
        setRows((current) => {
          const failedCredentials = current.some((row) => row.name === "credentials" && row.status === "fail");
          if (!failedCredentials) return current;
          return current.map((row) =>
            row.status === "pending" ? { ...row, status: "skipped", detail: "Skipped after credentials failure" } : row,
          );
        });
      }
    }

    return () => controller.abort();
  }, [checkNames]);

  const completed = rows.filter((row) => row.status !== "pending").length;
  const total = rows.length;
  const overallOk = doneOk === true;

  return (
    <>
      {error ? (
        <Alert variant="destructive" className="border-amber-500/25 bg-amber-500/5 text-foreground">
          <TriangleAlert className="size-4 text-amber-400" />
          <AlertTitle>Doctor could not complete</AlertTitle>
          <AlertDescription>
            {error} Try <code className="font-mono">aws sso login --profile {profile}</code>.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card className="border-border/70 bg-card/70">
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Preflight readiness</CardTitle>
              <CardDescription>Credential, infrastructure, service, and health checks</CardDescription>
            </div>
            <StatusBadge ok={overallOk}>{running ? "Running" : overallOk ? "Ready" : "Attention"}</StatusBadge>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div>
            <div className="mb-2 flex justify-between text-sm">
              <span className="text-muted-foreground">Checks completed</span>
              <span className="font-mono">
                {completed}/{total}
              </span>
            </div>
            <Progress value={total ? (completed / total) * 100 : 0} className="h-2" />
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {rows.map((row) => (
              <div key={row.name} className="flex gap-3 rounded-lg border border-border/60 bg-background/30 p-4">
                <RowIcon status={row.status} />
                <div className="min-w-0">
                  <p className="text-sm font-medium">{row.name}</p>
                  <p className="mt-1 break-words font-mono text-xs leading-relaxed text-muted-foreground">{row.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </>
  );
}

function RowIcon({ status }: { status: RowStatus }) {
  if (status === "ok") return <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-400" />;
  if (status === "fail") return <XCircle className="mt-0.5 size-4 shrink-0 text-amber-400" />;
  if (status === "skipped") return <MinusCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
  return <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />;
}

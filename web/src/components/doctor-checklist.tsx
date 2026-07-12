"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { CheckCircle2, LoaderCircle, MinusCircle, TriangleAlert, XCircle } from "lucide-react";

import { RefreshButton } from "@/components/refresh-button";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  applyDoctorStreamEvent,
  pendingDoctorRows,
  type DoctorRow,
  type DoctorUiEvent,
} from "@/lib/doctor-stream-ui";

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
  const { doneOk, error, rows, running } = useDoctorChecklistStream(checkNames);
  const completed = rows.filter((row) => row.status !== "pending").length;
  const total = rows.length;

  return (
    <>
      <DoctorErrorAlert error={error} profile={profile} />

      <Card className="border-border/70 bg-card/70">
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Preflight readiness</CardTitle>
              <CardDescription>Credential, infrastructure, service, and health checks</CardDescription>
            </div>
            <DoctorCompletionBadge doneOk={doneOk} running={running} />
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <DoctorProgress completed={completed} total={total} />
          <DoctorRows rows={rows} />
        </CardContent>
      </Card>
    </>
  );
}

function useDoctorChecklistStream(checkNames: readonly string[]): {
  readonly doneOk: boolean | null;
  readonly error: string | null;
  readonly rows: readonly DoctorRow[];
  readonly running: boolean;
} {
  const [rows, setRows] = useState<DoctorRow[]>(() => pendingDoctorRows(checkNames));
  const [error, setError] = useState<string | null>(null);
  const [doneOk, setDoneOk] = useState<boolean | null>(null);
  const [running, setRunning] = useState(true);

  useEffect(() => {
    const controller = new AbortController();

    void readDoctorStream({
      controller,
      onEvent: (event) => applyDoctorEvent(event, setRows, setDoneOk, setError),
      onFailure: (loadError) => markDoctorStreamFailed(loadError, setRows, setDoneOk, setError),
      onSettled: () => {
        if (!controller.signal.aborted) setRunning(false);
      },
    });

    return () => controller.abort();
  }, [checkNames]);

  return { doneOk, error, rows, running };
}

function DoctorErrorAlert({ error, profile }: { readonly error: string | null; readonly profile: string }) {
  if (!error) return null;
  return (
    <Alert variant="destructive" className="border-amber-500/25 bg-amber-500/5 text-foreground">
      <TriangleAlert className="size-4 text-amber-400" />
      <AlertTitle>Doctor could not complete</AlertTitle>
      <AlertDescription>
        {error} Try <code className="font-mono">aws sso login --profile {profile}</code>.
      </AlertDescription>
    </Alert>
  );
}

function DoctorCompletionBadge({
  doneOk,
  running,
}: {
  readonly doneOk: boolean | null;
  readonly running: boolean;
}) {
  return running || doneOk === null ? (
    <StatusBadge ok>Running</StatusBadge>
  ) : (
    <StatusBadge tone={doneOk ? "ok" : "warn"}>{doneOk ? "Ready" : "Attention"}</StatusBadge>
  );
}

function DoctorProgress({
  completed,
  total,
}: {
  readonly completed: number;
  readonly total: number;
}) {
  return (
    <div>
      <div className="mb-2 flex justify-between text-sm">
        <span className="text-muted-foreground">Checks completed</span>
        <span className="font-mono">
          {completed}/{total}
        </span>
      </div>
      <Progress value={total ? (completed / total) * 100 : 0} className="h-2" />
    </div>
  );
}

function DoctorRows({ rows }: { readonly rows: readonly DoctorRow[] }) {
  return (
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
  );
}

function RowIcon({ status }: { status: DoctorRow["status"] }) {
  if (status === "ok") return <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-400" />;
  if (status === "fail") return <XCircle className="mt-0.5 size-4 shrink-0 text-amber-400" />;
  if (status === "skipped") return <MinusCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
  return <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />;
}

async function readDoctorStream({
  controller,
  onEvent,
  onFailure,
  onSettled,
}: {
  readonly controller: AbortController;
  readonly onEvent: (event: DoctorUiEvent) => void;
  readonly onFailure: (error: unknown) => void;
  readonly onSettled: () => void;
}): Promise<void> {
  try {
    const response = await fetch("/api/doctor", { cache: "no-store", signal: controller.signal });
    assertDoctorResponse(response);
    await readDoctorLines(response.body.getReader(), onEvent);
  } catch (loadError) {
    if ((loadError as Error).name !== "AbortError") onFailure(loadError);
  } finally {
    onSettled();
  }
}

function assertDoctorResponse(response: Response): asserts response is Response & {
  readonly body: ReadableStream<Uint8Array>;
} {
  if (!response.ok || !response.body) throw new Error(`Doctor stream failed (${response.status}).`);
}

async function readDoctorLines(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onEvent: (event: DoctorUiEvent) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const parsed = splitDoctorLines(buffer + decoder.decode(value, { stream: true }));
    buffer = parsed.buffer;
    emitDoctorLines(parsed.lines, onEvent);
  }
  if (buffer.trim()) onEvent(parseDoctorLine(buffer));
}

function splitDoctorLines(text: string): { readonly lines: readonly string[]; readonly buffer: string } {
  const lines = text.split("\n");
  return { lines: lines.slice(0, -1), buffer: lines.at(-1) ?? "" };
}

function emitDoctorLines(lines: readonly string[], onEvent: (event: DoctorUiEvent) => void): void {
  for (const line of lines) {
    if (line.trim()) onEvent(parseDoctorLine(line));
  }
}

function parseDoctorLine(line: string): DoctorUiEvent {
  return JSON.parse(line) as DoctorUiEvent;
}

function applyDoctorEvent(
  event: DoctorUiEvent,
  setRows: Dispatch<SetStateAction<DoctorRow[]>>,
  setDoneOk: Dispatch<SetStateAction<boolean | null>>,
  setError: Dispatch<SetStateAction<string | null>>,
): void {
  if (event.type === "done") {
    setDoneOk(event.ok);
    if (event.error) setError(event.error);
  }
  setRows((current) => applyDoctorStreamEvent(current, event));
}

function markDoctorStreamFailed(
  loadError: unknown,
  setRows: Dispatch<SetStateAction<DoctorRow[]>>,
  setDoneOk: Dispatch<SetStateAction<boolean | null>>,
  setError: Dispatch<SetStateAction<string | null>>,
): void {
  setError(loadError instanceof Error ? loadError.message : String(loadError));
  setDoneOk(false);
  setRows((current) => applyDoctorStreamEvent(current, { type: "done", ok: false, env: "staging", error: "client" }));
}

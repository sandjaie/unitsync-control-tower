"use client";

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";

import type { OperationAction, OperationRun, OperationSource } from "@/lib/operation-runs";

type RunStateSetter = Dispatch<SetStateAction<OperationRun[]>>;
type SelectedStateSetter = Dispatch<SetStateAction<OperationRun | null>>;
type ErrorStateSetter = Dispatch<SetStateAction<string | null>>;
type RunLogStateSetter = Dispatch<SetStateAction<{ id: string; value: string }>>;

interface OperationLaunchInput {
  readonly action: OperationAction;
  readonly allowContractMigrations?: boolean;
  readonly confirmation: string;
  readonly artifactKey?: string;
  readonly buildVersion?: string;
  readonly source?: OperationSource;
}

export function useOperations() {
  const [runs, setRuns] = useState<OperationRun[]>([]);
  const [selected, setSelected] = useState<OperationRun | null>(null);
  const [runLog, setRunLog] = useState({ id: "", value: "" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const refreshRuns = useCallback(
    () => refreshOperationRuns(setRuns, setSelected, setError),
    [],
  );
  const launch = useCallback(
    (input: OperationLaunchInput) =>
      submitOperation(() => postOperation(input, "Operation could not be started."), {
        refreshRuns,
        setError,
        setSelected,
        setSubmitting,
      }),
    [refreshRuns],
  );
  const abandon = useCallback(
    (confirmation: string) =>
      submitOperation(
        () => postOperation({ abandon: true, confirmation }, "Could not abandon the running operation."),
        { refreshRuns, setError, setSelected, setSubmitting },
      ),
    [refreshRuns],
  );

  useRunsPolling(refreshRuns);
  useSelectedRunLog(selected, runs, setRunLog, setError);

  return {
    abandon,
    error,
    log: selected && runLog.id === selected.id ? runLog.value : "",
    launch,
    refreshRuns,
    runs,
    selected,
    setSelected,
    submitting,
  };
}

function useRunsPolling(refreshRuns: () => Promise<void>): void {
  useEffect(() => {
    void refreshRuns();
    const timer = window.setInterval(() => void refreshRuns(), 2500);
    return () => window.clearInterval(timer);
  }, [refreshRuns]);
}

function useSelectedRunLog(
  selected: OperationRun | null,
  runs: readonly OperationRun[],
  setRunLog: RunLogStateSetter,
  setError: ErrorStateSetter,
): void {
  useEffect(() => {
    if (!selected) return;
    void fetchOperationLog(selected.id)
      .then((log) => setRunLog({ id: selected.id, value: log }))
      .catch((loadError: unknown) => setError(formatUnknownError(loadError)));
  }, [selected, runs, setRunLog, setError]);
}

async function refreshOperationRuns(
  setRuns: RunStateSetter,
  setSelected: SelectedStateSetter,
  setError: ErrorStateSetter,
): Promise<void> {
  try {
    const runs = await fetchOperationRuns();
    setRuns(runs);
    setSelected((current) => selectedFromRuns(current, runs));
  } catch (refreshError) {
    setError(formatUnknownError(refreshError));
  }
}

function selectedFromRuns(current: OperationRun | null, runs: readonly OperationRun[]): OperationRun | null {
  return current ? (runs.find((run) => run.id === current.id) ?? current) : current;
}

async function fetchOperationRuns(): Promise<OperationRun[]> {
  const response = await fetch("/api/operations", { cache: "no-store" });
  if (!response.ok) throw new Error(`Could not refresh operations (${response.status}).`);
  const body = (await response.json()) as { runs?: OperationRun[] };
  return body.runs ?? [];
}

async function fetchOperationLog(id: string): Promise<string> {
  const response = await fetch(`/api/operations/${id}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Could not load operation log (${response.status}).`);
  const body = (await response.json()) as { log?: string };
  return body.log ?? "";
}

async function postOperation(body: object, fallback: string): Promise<OperationRun> {
  const response = await fetch("/api/operations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json()) as { run?: OperationRun; error?: string };
  if (!response.ok || !parsed.run) throw new Error(parsed.error ?? fallback);
  return parsed.run;
}

async function submitOperation(
  submit: () => Promise<OperationRun>,
  state: {
    readonly refreshRuns: () => Promise<void>;
    readonly setError: ErrorStateSetter;
    readonly setSelected: SelectedStateSetter;
    readonly setSubmitting: Dispatch<SetStateAction<boolean>>;
  },
): Promise<OperationRun | null> {
  state.setSubmitting(true);
  state.setError(null);
  try {
    const run = await submit();
    state.setSelected(run);
    await state.refreshRuns();
    return run;
  } catch (submitError) {
    state.setError(formatUnknownError(submitError));
    return null;
  } finally {
    state.setSubmitting(false);
  }
}

function formatUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

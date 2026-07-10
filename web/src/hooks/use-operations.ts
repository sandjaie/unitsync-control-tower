"use client";

import { useEffect, useState } from "react";

import type { OperationAction, OperationRun, OperationSource } from "@/lib/operation-runs";

export function useOperations() {
  const [runs, setRuns] = useState<OperationRun[]>([]);
  const [selected, setSelected] = useState<OperationRun | null>(null);
  const [runLog, setRunLog] = useState({ id: "", value: "" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    void refreshRuns();
    const timer = window.setInterval(() => void refreshRuns(), 2500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selected) return;
    void fetch(`/api/operations/${selected.id}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not load operation log (${response.status}).`);
        return response.json() as Promise<{ log?: string }>;
      })
      .then((body) => {
        setRunLog({ id: selected.id, value: body.log ?? "" });
      })
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      });
  }, [selected, runs]);

  async function refreshRuns() {
    try {
      const response = await fetch("/api/operations", { cache: "no-store" });
      if (!response.ok) throw new Error(`Could not refresh operations (${response.status}).`);
      const body = (await response.json()) as { runs?: OperationRun[] };
      setRuns(body.runs ?? []);
      setSelected((current) => (current ? (body.runs?.find((run) => run.id === current.id) ?? current) : current));
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : String(refreshError));
    }
  }

  async function launch(input: {
    action: OperationAction;
    allowContractMigrations?: boolean;
    confirmation: string;
    artifactKey?: string;
    buildVersion?: string;
    source?: OperationSource;
  }) {
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      const body = (await response.json()) as { run?: OperationRun; error?: string };
      if (!response.ok || !body.run) throw new Error(body.error ?? "Operation could not be started.");
      setSelected(body.run);
      await refreshRuns();
      return body.run;
    } catch (launchError) {
      setError(launchError instanceof Error ? launchError.message : String(launchError));
      return null;
    } finally {
      setSubmitting(false);
    }
  }

  async function abandon(confirmation: string) {
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ abandon: true, confirmation }),
      });
      const body = (await response.json()) as { run?: OperationRun; error?: string };
      if (!response.ok || !body.run) throw new Error(body.error ?? "Could not abandon the running operation.");
      setSelected(body.run);
      await refreshRuns();
      return body.run;
    } catch (abandonError) {
      setError(abandonError instanceof Error ? abandonError.message : String(abandonError));
      return null;
    } finally {
      setSubmitting(false);
    }
  }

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

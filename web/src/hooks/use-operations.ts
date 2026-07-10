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
      .then((response) => response.json())
      .then((body: { log?: string }) => setRunLog({ id: selected.id, value: body.log ?? "" }));
  }, [selected, runs]);

  async function refreshRuns() {
    const response = await fetch("/api/operations", { cache: "no-store" });
    const body = (await response.json()) as { runs?: OperationRun[] };
    setRuns(body.runs ?? []);
    setSelected((current) => (current ? (body.runs?.find((run) => run.id === current.id) ?? current) : current));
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

  return {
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

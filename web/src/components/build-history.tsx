/**
 * File: web/src/components/build-history.tsx
 * Purpose: Filter and inspect web console build operation history.
 * Consumers: web/src/components/history-tabs.tsx
 * Feature: UnitSync control tower history page.
 */
"use client";

import { useEffect, useState } from "react";
import { TerminalSquare } from "lucide-react";

import { HistoryColumnFilter } from "@/components/history-column-filter";
import { BuildRunDetail, sourceLabel } from "@/components/latest-build";
import { StatusBadge } from "@/components/status-badge";
import { operationRunTone } from "@/lib/overview-status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useOperations } from "@/hooks/use-operations";
import { buildActionLabel, filterBuildRuns } from "@/lib/build-actions";
import { matchesFilter } from "@/lib/audit-records";
import { formatLocalDate, formatLocalTime } from "@/lib/format-local";
import type { OperationRun } from "@/lib/operation-runs";

export function BuildHistory() {
  const { error, log, runs, selected, setSelected } = useOperations();
  const [whenFilter, setWhenFilter] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [identityFilter, setIdentityFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const builds = filterBuildRuns(runs);
  const selectedBuild = builds.find((run) => run.id === selected?.id) ?? null;

  useEffect(() => {
    const latest = filterBuildRuns(runs)[0];
    if (latest && !filterBuildRuns(runs).some((run) => run.id === selected?.id)) setSelected(latest);
  }, [runs, selected?.id, setSelected]);

  const rows = builds.map((run) => {
    const action = buildActionLabel(run.action);
    const source = sourceLabel(run);
    const version = buildVersion(run);
    return {
      run,
      action,
      source,
      version,
      whenText: `${formatLocalDate(run.startedAt)} ${formatLocalTime(run.startedAt)}`,
      identityText: `${version ?? ""} ${source}`,
    };
  });

  const filtered = rows.filter(
    (row) =>
      matchesFilter(row.whenText, whenFilter) &&
      matchesFilter(row.action, actionFilter) &&
      matchesFilter(row.identityText, identityFilter) &&
      matchesFilter(row.run.status, statusFilter),
  );

  return (
    <div className="flex flex-col gap-4">
      {error ? (
        <Alert variant="destructive">
          <TerminalSquare />
          <AlertTitle>Build history unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <Card className="border-border/70 bg-card/70">
        <CardHeader className="border-b border-border/60">
          <CardTitle>Web console builds</CardTitle>
          <CardDescription>
            Build operations started from this local web console.
            {builds.length ? ` Showing ${filtered.length} of ${builds.length}.` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-2">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="align-bottom">
                  <HistoryColumnFilter label="When" value={whenFilter} onChange={setWhenFilter} placeholder="Filter when…" />
                </TableHead>
                <TableHead className="align-bottom">
                  <HistoryColumnFilter label="Action" value={actionFilter} onChange={setActionFilter} placeholder="Filter action…" />
                </TableHead>
                <TableHead className="align-bottom">
                  <HistoryColumnFilter
                    label="Version or source"
                    value={identityFilter}
                    onChange={setIdentityFilter}
                    placeholder="Filter version or source…"
                  />
                </TableHead>
                <TableHead className="align-bottom text-right">
                  <HistoryColumnFilter
                    label="Status"
                    value={statusFilter}
                    onChange={setStatusFilter}
                    placeholder="Filter status…"
                    className="items-end"
                    inputClassName="max-w-40"
                  />
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length ? (
                filtered.map(({ action, run, source, version }) => (
                  <TableRow
                    key={run.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selectedBuild?.id === run.id}
                    className="cursor-pointer"
                    data-state={selectedBuild?.id === run.id ? "selected" : undefined}
                    onClick={() => setSelected(run)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setSelected(run);
                      }
                    }}
                  >
                    <TableCell className="min-w-40 font-mono text-xs text-muted-foreground">
                      <time dateTime={run.startedAt}>
                        <span className="block text-foreground/80">{formatLocalDate(run.startedAt)}</span>
                        <span>{formatLocalTime(run.startedAt)}</span>
                      </time>
                    </TableCell>
                    <TableCell className="min-w-44 font-medium">{action}</TableCell>
                    <TableCell className="min-w-52">
                      <p className="font-mono text-xs text-foreground/80">{version ?? "Version pending"}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">Source: {source}</p>
                    </TableCell>
                    <TableCell className="text-right">
                      <StatusBadge tone={operationRunTone(run.status)}>{run.status}</StatusBadge>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="h-24 text-center text-muted-foreground">
                    {builds.length
                      ? "No web builds match the current filters."
                      : "No web builds yet. Start one from Build."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {selectedBuild ? (
        <Card className="min-w-0 border-border/70 bg-card/70">
          <CardHeader>
            <div className="flex items-center justify-between gap-3">
              <div>
                <CardTitle>{buildActionLabel(selectedBuild.action)}</CardTitle>
                <CardDescription>{selectedBuild.id}</CardDescription>
              </div>
              <StatusBadge tone={operationRunTone(selectedBuild.status)}>{selectedBuild.status}</StatusBadge>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <BuildRunDetail run={selectedBuild} log={log} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

function buildVersion(run: OperationRun): string | null {
  return run.buildVersion ?? run.outputs?.[0]?.version ?? null;
}

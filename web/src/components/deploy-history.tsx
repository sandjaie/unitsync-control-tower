/**
 * File: web/src/components/deploy-history.tsx
 * Purpose: Filterable deployment audit table for a bounded recent window.
 * Consumers: web/src/components/history-tabs.tsx
 * Feature: UnitSync control tower deploy history filters.
 */

"use client";

import { useMemo, useState } from "react";

import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { matchesFilter } from "@/lib/audit-records";
import { auditView } from "@/lib/audit-view";
import type { AuditRecord } from "../../../dist/backend/src/audit.js";

export function DeployHistory({
  audits,
  sinceDays,
}: {
  readonly audits: readonly AuditRecord[];
  readonly sinceDays: number;
}) {
  const [whenFilter, setWhenFilter] = useState("");
  const [deploymentFilter, setDeploymentFilter] = useState("");
  const [whatFilter, setWhatFilter] = useState("");
  const [resultFilter, setResultFilter] = useState("");

  const rows = useMemo(
    () =>
      audits.map((audit) => {
        const view = auditView(audit);
        return {
          audit,
          view,
          whenText: `${formatDate(audit.timestamp)} ${formatTime(audit.timestamp)} ${audit.user}`,
          deploymentText: `${view.title} ${view.version ?? ""}`,
          whatText: `${view.summary} ${view.facts.map((fact) => `${fact.label} ${fact.value}`).join(" ")}`,
          resultText: view.result,
        };
      }),
    [audits],
  );

  const filtered = rows.filter(
    (row) =>
      matchesFilter(row.whenText, whenFilter) &&
      matchesFilter(row.deploymentText, deploymentFilter) &&
      matchesFilter(row.whatText, whatFilter) &&
      matchesFilter(row.resultText, resultFilter),
  );

  return (
    <Card className="border-border/70 bg-card/70">
      <CardHeader className="border-b border-border/60">
        <CardTitle>Deployment history</CardTitle>
        <CardDescription>
          Last {sinceDays} days of completed CLI or web mutations, with the selected release and final outcome.
          {audits.length ? ` Showing ${filtered.length} of ${audits.length}.` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="align-bottom">
                <ColumnFilter label="When" value={whenFilter} onChange={setWhenFilter} placeholder="Filter when…" />
              </TableHead>
              <TableHead className="align-bottom">
                <ColumnFilter
                  label="Deployment"
                  value={deploymentFilter}
                  onChange={setDeploymentFilter}
                  placeholder="Filter deployment…"
                />
              </TableHead>
              <TableHead className="align-bottom">
                <ColumnFilter
                  label="What happened"
                  value={whatFilter}
                  onChange={setWhatFilter}
                  placeholder="Filter what happened…"
                />
              </TableHead>
              <TableHead className="align-bottom text-right">
                <ColumnFilter
                  label="Result"
                  value={resultFilter}
                  onChange={setResultFilter}
                  placeholder="Filter result…"
                  className="items-end"
                  inputClassName="max-w-40"
                />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length ? (
              filtered.map(({ audit, view }) => (
                <TableRow key={`${audit.timestamp}-${audit.action}-${audit.artifact ?? audit.gitSha ?? "record"}`}>
                  <TableCell className="min-w-40 font-mono text-xs text-muted-foreground">
                    <time dateTime={audit.timestamp}>
                      <span className="block text-foreground/80">{formatDate(audit.timestamp)}</span>
                      <span>
                        {formatTime(audit.timestamp)} · {audit.user}
                      </span>
                    </time>
                  </TableCell>
                  <TableCell className="min-w-48">
                    <p className="font-medium">{view.title}</p>
                    <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                      {view.version ?? "No release identity recorded"}
                    </p>
                  </TableCell>
                  <TableCell className="min-w-64 whitespace-normal py-3">
                    <p className="text-sm leading-5">{view.summary}</p>
                    {view.facts.length ? (
                      <details className="mt-1.5 text-xs text-muted-foreground">
                        <summary className="cursor-pointer select-none hover:text-foreground">Technical details</summary>
                        <dl className="mt-2 grid gap-x-4 gap-y-1 border-l border-border pl-3 sm:grid-cols-[auto_1fr]">
                          {view.facts.map((fact) => (
                            <div key={fact.label} className="contents">
                              <dt>{fact.label}</dt>
                              <dd className="break-all font-mono text-foreground/80">{fact.value}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    ) : null}
                  </TableCell>
                  <TableCell className="py-3 text-right align-top">
                    <StatusBadge ok={audit.ok}>{view.result}</StatusBadge>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={4} className="h-24 text-center text-muted-foreground">
                  {audits.length
                    ? "No deployments match the current filters."
                    : `No deployment history in the last ${sinceDays} days.`}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ColumnFilter({
  label,
  value,
  onChange,
  placeholder,
  className,
  inputClassName,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
  inputClassName?: string;
}) {
  return (
    <div className={`flex flex-col gap-2 ${className ?? ""}`.trim()}>
      <span>{label}</span>
      <Input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={`Filter by ${label.toLowerCase()}`}
        autoComplete="off"
        spellCheck={false}
        className={`h-8 w-full font-normal ${inputClassName ?? ""}`.trim()}
      />
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(value));
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("en", { timeStyle: "medium" }).format(new Date(value));
}

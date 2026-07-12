/**
 * File: web/src/components/latest-build.tsx
 * Purpose: Show the latest web-launched build and its live output.
 * Consumers: web/src/components/build-launcher.tsx, web/src/components/build-history.tsx
 * Feature: UnitSync control tower history page.
 */
"use client";

import { Fragment, useEffect } from "react";
import { Box, Database, PackageCheck } from "lucide-react";

import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { buildActionLabel, latestBuildRun, resolveLatestBuildSelection } from "@/lib/build-actions";
import type { OperationRun } from "@/lib/operation-runs";
import { operationRunTone } from "@/lib/overview-status";

export function LatestBuild({
  runs,
  selected,
  log,
  onSelect,
}: {
  runs: OperationRun[];
  selected: OperationRun | null;
  log: string;
  onSelect: (run: OperationRun) => void;
}) {
  const run = latestBuildRun(runs);

  useEffect(() => {
    const next = resolveLatestBuildSelection(runs, selected);
    if (next && selected?.id !== next.id) onSelect(next);
  }, [runs, selected, onSelect]);

  return (
    <Card className="min-w-0 border-border/70 bg-card/70">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <div>
            <CardTitle>Latest build</CardTitle>
            {run ? (
              <CardDescription>
                {buildActionLabel(run.action)} · {run.id}
              </CardDescription>
            ) : null}
          </div>
          {run ? <StatusBadge tone={operationRunTone(run.status)}>{run.status}</StatusBadge> : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!run ? <p className="text-sm text-muted-foreground">No builds yet.</p> : null}
        {run ? <BuildRunDetail run={run} log={selected?.id === run.id ? log : ""} /> : null}
      </CardContent>
    </Card>
  );
}

export function BuildRunDetail({ run, log }: { run: OperationRun; log: string }) {
  return (
    <>
      {run.status === "failed" && run.error ? (
        <Alert variant="destructive">
          <AlertTitle>Build failed</AlertTitle>
          <AlertDescription>{run.error}</AlertDescription>
        </Alert>
      ) : null}
      {run.status === "succeeded" && run.outputs?.length ? <BuildOutputSummary run={run} /> : null}
      {run.status === "succeeded" && !run.outputs?.length ? (
        <p className="text-xs text-muted-foreground">
          This run predates structured build receipts. New successful builds list their published outputs here.
        </p>
      ) : null}
      <pre className="h-80 overflow-auto rounded-md border border-border/60 bg-black/45 p-4 font-mono text-xs leading-relaxed text-zinc-300">
        {log || "Waiting for output…"}
      </pre>
    </>
  );
}

function BuildOutputSummary({ run }: { run: OperationRun }) {
  const outputs = run.outputs ?? [];
  return (
    <Card size="sm" className="bg-primary/5 ring-primary/20">
      <CardHeader>
        <div className="flex items-center gap-2">
          <PackageCheck className="size-4 text-primary" />
          <CardTitle>Build outputs</CardTitle>
        </div>
        <CardDescription>
          Published from {sourceLabel(run)} · {outputs.length} {outputs.length === 1 ? "output" : "outputs"}
        </CardDescription>
      </CardHeader>
      <Separator />
      <CardContent className="flex flex-col">
        {outputs.map((output, index) => (
          <Fragment key={`${output.kind}-${output.target}`}>
            {index > 0 ? <Separator /> : null}
            <div className="grid gap-3 py-3 lg:grid-cols-[minmax(10rem,0.55fr)_minmax(0,1.45fr)]">
              <div className="flex items-start gap-2">
                {output.kind === "ecr-image" ? (
                  output.target === "backend" ? <Box className="mt-0.5 size-4 text-primary" /> : <Database className="mt-0.5 size-4 text-primary" />
                ) : <PackageCheck className="mt-0.5 size-4 text-primary" />}
                <div>
                  <p className="font-medium">{outputTitle(output)}</p>
                  <p className="text-xs text-muted-foreground">{output.kind === "ecr-image" ? "Amazon ECR image" : "S3 build artifact"}</p>
                </div>
              </div>
              <dl className="grid min-w-0 gap-2 text-xs">
                <OutputValue label="Version" value={output.version} />
                {output.kind === "ecr-image" ? (
                  <>
                    <OutputValue label="Image ref" value={output.ref} />
                    <OutputValue label="Digest" value={output.digest} />
                  </>
                ) : (
                  <>
                    <OutputValue label="Artifact" value={output.artifactKey} />
                    <OutputValue label="Size" value={formatBytes(output.sizeBytes)} />
                  </>
                )}
              </dl>
            </div>
          </Fragment>
        ))}
      </CardContent>
    </Card>
  );
}

function OutputValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid min-w-0 gap-1 sm:grid-cols-[5rem_minmax(0,1fr)] sm:items-start">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-all font-mono text-foreground">{value}</dd>
    </div>
  );
}

function outputTitle(output: NonNullable<OperationRun["outputs"]>[number]): string {
  if (output.kind === "ecr-image") return output.target === "backend" ? "Backend API" : "Flyway migrator";
  return output.target === "cac" ? "Community Admin" : "Platform Admin";
}

export function sourceLabel(run: OperationRun): string {
  if (!run.source) return "the selected source";
  switch (run.source.kind) {
    case "develop": return "develop";
    case "branch": return run.source.name;
    case "release": return run.source.tag;
    case "develop-commit": return run.source.sha.slice(0, 7);
    case "custom": return run.source.value;
  }
}

function formatBytes(bytes: number): string {
  return bytes < 1_000_000 ? `${(bytes / 1_000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

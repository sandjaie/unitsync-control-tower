"use client";

import { useState } from "react";
import { Boxes, Hammer, MonitorUp, TerminalSquare } from "lucide-react";

import { OperationConfirm } from "@/components/operation-confirm";
import { OperationRunMonitor } from "@/components/operation-run-monitor";
import { SourceRefPicker } from "@/components/source-ref-picker";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useOperations } from "@/hooks/use-operations";
import type { OperationAction, OperationSource } from "@/lib/operation-runs";

const builds: { action: OperationAction; title: string; description: string; icon: typeof Hammer }[] = [
  {
    action: "build",
    title: "Backend release pair",
    description: "Build and publish the backend API and Flyway migrator together under one UnitSync version.",
    icon: Boxes,
  },
  {
    action: "build-cac",
    title: "Community Admin artifact",
    description: "Build a staging-locked CAC bundle and publish its immutable versioned artifact.",
    icon: MonitorUp,
  },
  {
    action: "build-platform",
    title: "Platform Admin artifact",
    description: "Build a staging-locked Platform Admin bundle and publish its immutable versioned artifact.",
    icon: Hammer,
  },
];

export function BuildLauncher() {
  const [source, setSource] = useState<OperationSource>({ kind: "develop" });
  const operations = useOperations();
  const sourceLabel = labelFor(source);

  return (
    <div className="flex flex-col gap-6">
      {operations.error ? (
        <Alert variant="destructive">
          <TerminalSquare className="size-4" />
          <AlertTitle>Build not started</AlertTitle>
          <AlertDescription>{operations.error}</AlertDescription>
        </Alert>
      ) : null}

      <SourceRefPicker value={source} onChange={setSource} />

      <div className="grid gap-4 lg:grid-cols-3">
        {builds.map((build) => (
          <Card key={build.action} className="border-border/70 bg-card/70">
            <CardHeader>
              <build.icon className="size-5 text-primary" />
              <CardTitle>{build.title}</CardTitle>
              <CardDescription className="min-h-12">{build.description}</CardDescription>
            </CardHeader>
            <CardContent>
              <OperationConfirm
                title={`Build ${build.title}`}
                description={`Build from UnitSync ${sourceLabel}. Control Tower derives the version from UnitSync's deployment identity and refuses an existing version.`}
                label="Start build"
                disabled={operations.submitting}
                onLaunch={async (confirmation) => {
                  await operations.launch({ action: build.action, confirmation, source });
                }}
              />
            </CardContent>
          </Card>
        ))}
      </div>

      <OperationRunMonitor
        runs={operations.runs}
        selected={operations.selected}
        log={operations.log}
        onSelect={operations.setSelected}
      />
    </div>
  );
}

function labelFor(source: OperationSource): string {
  switch (source.kind) {
    case "develop": return "develop";
    case "branch": return source.name;
    case "release": return source.tag;
    case "develop-commit": return source.sha;
    case "custom": return source.value;
  }
  throw new Error("Unsupported UnitSync source.");
}

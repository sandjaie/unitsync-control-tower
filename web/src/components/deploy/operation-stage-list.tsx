/**
 * File: web/src/components/deploy/operation-stage-list.tsx
 * Purpose: Deployment operation stage list rendered inside the flight-path dialog.
 * Consumers: web/src/components/deploy-operation-dialog.tsx
 * Feature: UnitSync control tower web operations.
 */

import { CheckCircle2, Circle, LoaderCircle, XCircle } from "lucide-react";

import type { DeploymentStageStatus, DeploymentStage } from "@/lib/deploy-stages";
import { cn } from "@/lib/utils";

export function OperationStageList({ stages }: { readonly stages: DeploymentStage[] }) {
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-1">
      {stages.map((stage, index) => (
        <li key={stage.id} className="relative flex items-start gap-3 rounded-lg px-2 py-2">
          <StageIcon status={stage.status} />
          <div className="min-w-0">
            <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground">Stage {index + 1}</p>
            <p className={cn("text-sm", stage.status === "running" && "font-medium text-primary")}>{stage.label}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function StageIcon({ status }: { readonly status: DeploymentStageStatus }) {
  if (status === "succeeded") return <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />;
  if (status === "failed") return <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" />;
  if (status === "running") return <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-primary" />;
  return <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground/45" />;
}

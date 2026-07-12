/**
 * File: web/src/components/deploy/backend-maintenance-card.tsx
 * Purpose: Backend rollback and prune maintenance card for the deploy page.
 * Consumers: web/src/components/deploy-launcher.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import { RotateCcw, Trash2 } from "lucide-react";

import { DeployAction } from "@/components/deploy/deploy-action";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function BackendMaintenanceCard({
  disabled,
  onRollback,
  onPrune,
}: {
  disabled: boolean;
  onRollback: (confirmation: string) => Promise<void>;
  onPrune: (confirmation: string) => Promise<void>;
}) {
  return (
    <Card className="border-border/70 bg-card/70">
      <CardHeader>
        <CardTitle>Backend maintenance</CardTitle>
        <CardDescription>Service recovery and task-definition housekeeping are kept separate from choosing a release.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <DeployAction
          title="Rollback service"
          description="Revert ECS to the verified previous task definition. Database changes remain forward-only."
          icon={RotateCcw}
          disabled={disabled}
          destructive
          onLaunch={onRollback}
        />
        <DeployAction
          title="Prune revisions"
          description="Deregister stale backend and Flyway task definitions while keeping the newest 20."
          icon={Trash2}
          disabled={disabled}
          onLaunch={onPrune}
        />
      </CardContent>
    </Card>
  );
}

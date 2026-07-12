/**
 * File: web/src/components/deploy-launcher.tsx
 * Purpose: Client deploy catalog UI that lazy-loads ECR/S3 options after paint.
 * Consumers: web/src/app/deploy/page.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

"use client";

import { useState } from "react";
import { RefreshCw, TerminalSquare } from "lucide-react";

import { BackendMaintenanceCard } from "@/components/deploy/backend-maintenance-card";
import { BackendReleaseCard } from "@/components/deploy/backend-release-card";
import { FrontendAppPanel } from "@/components/deploy/frontend-app-panel";
import { DeployOperationDialog } from "@/components/deploy-operation-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useDeployCatalog } from "@/hooks/use-deploy-catalog";
import { useOperations } from "@/hooks/use-operations";
import { formatLocalDateTime } from "@/lib/format-local";
import { backendDeployLaunchArgs, FRONTEND_APPS, frontendDeployLaunchArgs, type FrontendAppKey } from "@/lib/deploy-catalog";
import { cn } from "@/lib/utils";

const EMPTY_FRONTEND_STATE: Record<FrontendAppKey, string> = { cac: "", platform: "" };

export function DeployLauncher() {
  const operations = useOperations();
  const [backendQuery, setBackendQuery] = useState("");
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [artifactQueries, setArtifactQueries] = useState<Record<FrontendAppKey, string>>(EMPTY_FRONTEND_STATE);
  const [buildVersion, setBuildVersion] = useState("");
  const [selectedArtifacts, setSelectedArtifacts] = useState<Record<FrontendAppKey, string>>(EMPTY_FRONTEND_STATE);
  const catalog = useDeployCatalog();
  const catalogFetchedLabel = catalog.fetchedAt ? formatLocalDateTime(catalog.fetchedAt) : null;

  return (
    <div className="flex flex-col gap-6">
      {operations.error ? (
        <Alert variant="destructive">
          <TerminalSquare className="size-4" />
          <AlertTitle>Deployment not started</AlertTitle>
          <AlertDescription>{operations.error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card/45 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <Badge variant="outline" className="mb-1.5 border-primary/30 text-primary">
            <span className="size-1.5 rounded-full bg-primary" /> Live AWS catalog
          </Badge>
          <p className="text-xs text-muted-foreground">
            {catalog.loading
              ? "Loading complete ECR release history and S3 frontend artifacts…"
              : `Complete backend release history from ECR and all frontend artifacts from S3 · fetched ${catalogFetchedLabel ?? "just now"}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <DeployOperationDialog
            runs={operations.runs}
            selected={operations.selected}
            log={operations.log}
            open={monitorOpen}
            onOpenChange={setMonitorOpen}
            onSelect={operations.setSelected}
            onApproveContractMigrations={async (run) => {
              if (!run.buildVersion) return;
              await operations.launch({
                action: run.action,
                allowContractMigrations: true,
                confirmation: "staging",
                buildVersion: run.buildVersion,
                ...(run.source ? { source: run.source } : {}),
              });
            }}
            onAbandon={async (confirmation) => {
              await operations.abandon(confirmation);
            }}
            abandoning={operations.submitting}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={catalog.loading || operations.submitting}
            onClick={() => void catalog.refreshCatalog()}
          >
            <RefreshCw data-icon="inline-start" className={cn(catalog.loading && "animate-spin")} />
            {catalog.loading ? "Refreshing" : "Refresh catalog"}
          </Button>
        </div>
      </div>

      <BackendReleaseCard
        builds={catalog.builds}
        buildsError={catalog.buildsError}
        loading={catalog.loading}
        submitting={operations.submitting}
        backendQuery={backendQuery}
        selectedBuildVersion={buildVersion}
        onBackendQueryChange={setBackendQuery}
        onBuildVersionChange={setBuildVersion}
        onDeploy={async (confirmation, selectedBuildVersion) => {
          if (await operations.launch({ ...backendDeployLaunchArgs(selectedBuildVersion), confirmation })) setMonitorOpen(true);
        }}
      />

      <Card className="border-border/70 bg-card/70">
        <CardHeader>
          <CardTitle>Frontend releases</CardTitle>
          <CardDescription>Choose an immutable staging artifact already published by the Build page. Deploy does not rebuild source.</CardDescription>
          <CardAction><Badge variant="secondary">S3 · {catalog.artifacts.length} artifacts</Badge></CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {catalog.artifactsError ? <Alert variant="destructive"><AlertTitle>Frontend releases unavailable</AlertTitle><AlertDescription>{catalog.artifactsError}</AlertDescription></Alert> : null}
          <div className="grid gap-4 lg:grid-cols-2">
            {FRONTEND_APPS.map((app) => (
              <FrontendAppPanel
                key={app}
                app={app}
                artifacts={catalog.artifacts}
                query={artifactQueries[app]}
                selectedArtifactKey={selectedArtifacts[app]}
                loading={catalog.loading}
                submitting={operations.submitting}
                onQueryChange={(query) => setArtifactQueries((current) => ({ ...current, [app]: query }))}
                onSelectedArtifactChange={(key) => setSelectedArtifacts((current) => ({ ...current, [app]: key }))}
                onDeploy={async (confirmation, artifactKey) => {
                  if (await operations.launch({ ...frontendDeployLaunchArgs(app, artifactKey), confirmation })) setMonitorOpen(true);
                }}
              />
            ))}
          </div>
        </CardContent>
      </Card>

      <BackendMaintenanceCard
        disabled={operations.submitting}
        onRollback={async (confirmation) => {
          if (await operations.launch({ action: "rollback", confirmation })) setMonitorOpen(true);
        }}
        onPrune={async (confirmation) => {
          if (await operations.launch({ action: "prune", confirmation })) setMonitorOpen(true);
        }}
      />
    </div>
  );
}

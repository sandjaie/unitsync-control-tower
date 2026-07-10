/**
 * File: web/src/components/deploy-launcher.tsx
 * Purpose: Client deploy catalog UI that lazy-loads ECR/S3 options after paint.
 * Consumers: web/src/app/deploy/page.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

"use client";

import { useEffect, useRef, useState } from "react";
import { PackageCheck, RefreshCw, Rocket, RotateCcw, TerminalSquare, Trash2 } from "lucide-react";

import { DeployOperationDialog } from "@/components/deploy-operation-dialog";
import { OperationConfirm } from "@/components/operation-confirm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useOperations } from "@/hooks/use-operations";
import type { FrontendArtifactOption } from "@/lib/control-tower";
import { cn } from "@/lib/utils";

interface PublishedBuild {
  readonly version: string;
  readonly backendDigest: string;
  readonly migrateDigest: string;
  readonly pushedAt?: string;
}

interface DeployCatalogResponse {
  readonly builds: PublishedBuild[];
  readonly buildsError: string | null;
  readonly artifacts: FrontendArtifactOption[];
  readonly artifactsError: string | null;
  readonly fetchedAt: string;
}

const FRONTEND_APPS = ["cac", "platform"] as const;

export function DeployLauncher() {
  const operations = useOperations();
  const [loading, setLoading] = useState(true);
  const [builds, setBuilds] = useState<PublishedBuild[]>([]);
  const [buildsError, setBuildsError] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<FrontendArtifactOption[]>([]);
  const [artifactsError, setArtifactsError] = useState<string | null>(null);
  const [catalogFetchedAt, setCatalogFetchedAt] = useState<string | null>(null);
  const [backendQuery, setBackendQuery] = useState("");
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [artifactQueries, setArtifactQueries] = useState<Record<"cac" | "platform", string>>({ cac: "", platform: "" });
  const [buildVersion, setBuildVersion] = useState("");
  const [selectedArtifacts, setSelectedArtifacts] = useState<Record<"cac" | "platform", string>>({ cac: "", platform: "" });
  const refreshAbort = useRef<AbortController | null>(null);
  const selectedBuild = builds.find((build) => build.version === buildVersion) ?? builds[0];
  const selectedBuildVersion = selectedBuild?.version ?? "";
  const filteredBuilds = builds.filter((build) => catalogMatches(
    [build.version, build.backendDigest, build.migrateDigest],
    backendQuery,
  ));
  const catalogFetchedLabel = catalogFetchedAt ? formatLocalDate(catalogFetchedAt) : null;

  useEffect(() => {
    void refreshCatalog();
    return () => {
      refreshAbort.current?.abort();
    };
  }, []);

  async function refreshCatalog() {
    refreshAbort.current?.abort();
    const controller = new AbortController();
    refreshAbort.current = controller;
    setLoading(true);
    setBuildsError(null);
    setArtifactsError(null);
    try {
      const response = await fetch("/api/deploy-catalog", { cache: "no-store", signal: controller.signal });
      const body = (await response.json()) as DeployCatalogResponse & { error?: string };
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(body.error ?? "Deploy catalog is unavailable.");
      setBuilds(body.builds);
      setBuildsError(body.buildsError);
      setArtifacts(body.artifacts);
      setArtifactsError(body.artifactsError);
      setCatalogFetchedAt(body.fetchedAt);
      setBuildVersion((current) => current || body.builds[0]?.version || "");
      setSelectedArtifacts((current) => ({
        cac: current.cac || body.artifacts.find((artifact) => artifact.app === "cac")?.key || "",
        platform: current.platform || body.artifacts.find((artifact) => artifact.app === "platform")?.key || "",
      }));
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      const message = error instanceof Error ? error.message : String(error);
      setBuildsError(message);
      setArtifactsError(message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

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
            {loading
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
            disabled={loading || operations.submitting}
            onClick={() => void refreshCatalog()}
          >
            <RefreshCw data-icon="inline-start" className={cn(loading && "animate-spin")} />
            {loading ? "Refreshing" : "Refresh catalog"}
          </Button>
        </div>
      </div>

      <Card className="border-border/70 bg-card/70">
        <CardHeader>
          <CardTitle>Backend release</CardTitle>
          <CardDescription>
            One version always represents the matching backend API and Flyway images. Deployment runs the migration gate first.
          </CardDescription>
          <CardAction><Badge variant="secondary">ECR · {builds.length} releases</Badge></CardAction>
        </CardHeader>
        <CardContent className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(18rem,0.7fr)]">
          <div className="flex min-w-0 flex-col gap-3">
            {buildsError ? (
              <Alert variant="destructive"><AlertTitle>Backend releases unavailable</AlertTitle><AlertDescription>{buildsError}</AlertDescription></Alert>
            ) : null}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="backend-filter" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Filter releases</label>
                <span className="text-xs text-muted-foreground">{filteredBuilds.length} of {builds.length}</span>
              </div>
              <Input
                id="backend-filter"
                type="search"
                value={backendQuery}
                onChange={(event) => setBackendQuery(event.target.value)}
                placeholder="Version, branch, or digest"
                autoComplete="off"
                spellCheck={false}
              />
              <label htmlFor="backend-release" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Release version</label>
              <Select value={selectedBuildVersion || undefined} onValueChange={setBuildVersion} disabled={loading || !filteredBuilds.length || operations.submitting}>
                <SelectTrigger id="backend-release" className="w-full font-mono">
                  <SelectValue placeholder={loading ? "Loading releases…" : "Choose a published release"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel>{filteredBuilds.length ? "Matching API + Flyway releases" : "No matching releases"}</SelectLabel>
                    {filteredBuilds.map((build) => <SelectItem key={build.version} value={build.version}>{build.version}</SelectItem>)}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            {selectedBuild ? (
              <div className="grid gap-2 rounded-lg border border-border/60 bg-background/35 p-3 sm:grid-cols-2">
                <Digest label="Backend API" value={selectedBuild.backendDigest} />
                <Digest label="Flyway" value={selectedBuild.migrateDigest} />
                <p className="text-xs text-muted-foreground sm:col-span-2">Published {formatUtcDate(selectedBuild.pushedAt)}</p>
              </div>
            ) : null}
          </div>

          <div className="flex flex-col justify-between gap-5 rounded-lg border border-primary/20 bg-primary/[0.035] p-4">
            <div>
              <div className="mb-3 flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary"><Rocket className="size-5" /></div>
              <p className="font-medium">Deploy the complete release</p>
              <p className="mt-1 text-sm text-muted-foreground">Flyway gate → backend rollout → verification → smoke → prune.</p>
            </div>
            <OperationConfirm
              title={`Deploy release ${selectedBuildVersion || ""}`.trim()}
              description="Deploy the selected backend API and Flyway image pair. Database migrations are forward-only and run before the ECS rollout."
              label="Deploy release"
              disabled={loading || !selectedBuildVersion || operations.submitting}
              onLaunch={async (confirmation) => {
                if (await operations.launch({ action: "deploy", confirmation, buildVersion: selectedBuildVersion })) setMonitorOpen(true);
              }}
            />
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/70 bg-card/70">
        <CardHeader>
          <CardTitle>Frontend releases</CardTitle>
          <CardDescription>Choose an immutable staging artifact already published by the Build page. Deploy does not rebuild source.</CardDescription>
          <CardAction><Badge variant="secondary">S3 · {artifacts.length} artifacts</Badge></CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {artifactsError ? <Alert variant="destructive"><AlertTitle>Frontend releases unavailable</AlertTitle><AlertDescription>{artifactsError}</AlertDescription></Alert> : null}
          <div className="grid gap-4 lg:grid-cols-2">
            {FRONTEND_APPS.map((app) => {
              const appArtifacts = artifacts.filter((artifact) => artifact.app === app);
              const options = appArtifacts.filter((artifact) => catalogMatches([artifact.version, artifact.key], artifactQueries[app]));
              const selectedArtifact = appArtifacts.find((artifact) => artifact.key === selectedArtifacts[app]) ?? appArtifacts[0];
              const selectedArtifactKey = selectedArtifact?.key ?? "";
              const name = app === "cac" ? "Community Admin" : "Platform Admin";
              return (
                <div key={app} className="flex min-w-0 flex-col gap-4 rounded-lg border border-border/60 bg-background/30 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">{name}</p>
                      <p className="text-xs text-muted-foreground">{options.length} of {appArtifacts.length} staging artifacts</p>
                    </div>
                    <PackageCheck className="size-5 text-primary" />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label htmlFor={`${app}-artifact-filter`} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Filter artifacts</label>
                    <Input
                      id={`${app}-artifact-filter`}
                      type="search"
                      value={artifactQueries[app]}
                      onChange={(event) => setArtifactQueries((current) => ({ ...current, [app]: event.target.value }))}
                      placeholder="Version, branch, or S3 key"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                  <label htmlFor={`${app}-artifact`} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Artifact version</label>
                  <Select
                    value={selectedArtifactKey || undefined}
                    onValueChange={(value) => setSelectedArtifacts((current) => ({ ...current, [app]: value }))}
                    disabled={loading || !options.length || operations.submitting}
                  >
                    <SelectTrigger id={`${app}-artifact`} className="w-full font-mono text-xs">
                      <SelectValue placeholder={loading ? "Loading artifacts…" : "Choose a published artifact"} />
                    </SelectTrigger>
                    <SelectContent><SelectGroup><SelectLabel>{options.length ? "Matching S3 artifacts" : "No matching artifacts"}</SelectLabel>
                      {options.map((artifact) => <SelectItem key={artifact.key} value={artifact.key}>{artifact.version ?? artifact.key}</SelectItem>)}
                    </SelectGroup></SelectContent>
                  </Select>
                  {selectedArtifact ? (
                    <div className="min-w-0 rounded-md bg-muted/35 px-3 py-2">
                      <p className="truncate font-mono text-xs" title={selectedArtifact.key}>{selectedArtifact.key}</p>
                      <p className="mt-1 text-xs text-muted-foreground">Built {formatUtcDate(selectedArtifact.builtAt ?? undefined)}</p>
                    </div>
                  ) : null}
                  <OperationConfirm
                    title={`Deploy ${name}`}
                    description={`Sync the selected ${name} artifact to staging S3 and invalidate CloudFront /index.html.`}
                    label={`Deploy ${name}`}
                    disabled={loading || !selectedArtifactKey || operations.submitting}
                    onLaunch={async (confirmation) => {
                      if (await operations.launch({ action: `deploy-${app}`, confirmation, artifactKey: selectedArtifactKey })) setMonitorOpen(true);
                    }}
                  />
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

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
            disabled={operations.submitting}
            destructive
            onLaunch={async (confirmation) => {
              if (await operations.launch({ action: "rollback", confirmation })) setMonitorOpen(true);
            }}
          />
          <DeployAction
            title="Prune revisions"
            description="Deregister stale backend and Flyway task definitions while keeping the newest 20."
            icon={Trash2}
            disabled={operations.submitting}
            onLaunch={async (confirmation) => {
              if (await operations.launch({ action: "prune", confirmation })) setMonitorOpen(true);
            }}
          />
        </CardContent>
      </Card>
    </div>
  );
}

function Digest({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="truncate font-mono text-xs" title={value}>{value}</p>
    </div>
  );
}

function DeployAction({
  title,
  description,
  icon: Icon,
  disabled,
  destructive = false,
  onLaunch,
}: {
  title: string;
  description: string;
  icon: typeof Rocket;
  disabled: boolean;
  destructive?: boolean;
  onLaunch: (confirmation: string) => Promise<void>;
}) {
  return (
    <Card size="sm" className="border-border/60 bg-background/30">
      <CardHeader>
        <Icon className="size-5 text-primary" />
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <OperationConfirm title={title} description={description} label={title} destructive={destructive} disabled={disabled} onLaunch={onLaunch} />
      </CardContent>
    </Card>
  );
}

function formatUtcDate(value?: string) {
  if (!value) return "time unavailable";
  return `${new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(value))} UTC`;
}

function formatLocalDate(value: string) {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(value));
}

function catalogMatches(values: Array<string | null | undefined>, query: string) {
  const needle = query.trim().toLowerCase();
  return !needle || values.some((value) => value?.toLowerCase().includes(needle));
}

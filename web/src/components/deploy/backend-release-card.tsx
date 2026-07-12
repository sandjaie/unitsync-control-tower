/**
 * File: web/src/components/deploy/backend-release-card.tsx
 * Purpose: Backend API and Flyway release selector for the deploy page.
 * Consumers: web/src/components/deploy-launcher.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import { Rocket } from "lucide-react";

import { Digest } from "@/components/deploy/digest";
import { OperationConfirm } from "@/components/operation-confirm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import { catalogMatches, formatUtcDate, type PublishedBuild } from "@/lib/deploy-catalog";

export function BackendReleaseCard({
  builds,
  buildsError,
  loading,
  submitting,
  backendQuery,
  selectedBuildVersion,
  onBackendQueryChange,
  onBuildVersionChange,
  onDeploy,
}: {
  builds: PublishedBuild[];
  buildsError: string | null;
  loading: boolean;
  submitting: boolean;
  backendQuery: string;
  selectedBuildVersion: string;
  onBackendQueryChange: (query: string) => void;
  onBuildVersionChange: (version: string) => void;
  onDeploy: (confirmation: string, buildVersion: string) => Promise<void>;
}) {
  const selectedBuild = builds.find((build) => build.version === selectedBuildVersion) ?? builds[0];
  const activeBuildVersion = selectedBuild?.version ?? "";
  const filteredBuilds = builds.filter((build) => catalogMatches(
    [build.version, build.backendDigest, build.migrateDigest],
    backendQuery,
  ));

  return (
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
              onChange={(event) => onBackendQueryChange(event.target.value)}
              placeholder="Version, branch, or digest"
              autoComplete="off"
              spellCheck={false}
            />
            <label htmlFor="backend-release" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Release version</label>
            <Select value={activeBuildVersion || undefined} onValueChange={onBuildVersionChange} disabled={loading || !filteredBuilds.length || submitting}>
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
            title={`Deploy release ${activeBuildVersion || ""}`.trim()}
            description="Deploy the selected backend API and Flyway image pair. Database migrations are forward-only and run before the ECS rollout."
            label="Deploy release"
            disabled={loading || !activeBuildVersion || submitting}
            onLaunch={(confirmation) => onDeploy(confirmation, activeBuildVersion)}
          />
        </div>
      </CardContent>
    </Card>
  );
}

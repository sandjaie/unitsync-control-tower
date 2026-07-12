/**
 * File: web/src/components/deploy/frontend-app-panel.tsx
 * Purpose: Per-frontend artifact selector and deploy launcher panel.
 * Consumers: web/src/components/deploy-launcher.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import { PackageCheck } from "lucide-react";

import { OperationConfirm } from "@/components/operation-confirm";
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
import type { FrontendArtifactOption } from "@/lib/control-tower";
import { catalogMatches, formatUtcDate, frontendAppName, type FrontendAppKey } from "@/lib/deploy-catalog";

export function FrontendAppPanel({
  app,
  artifacts,
  query,
  selectedArtifactKey,
  loading,
  submitting,
  onQueryChange,
  onSelectedArtifactChange,
  onDeploy,
}: {
  app: FrontendAppKey;
  artifacts: FrontendArtifactOption[];
  query: string;
  selectedArtifactKey: string;
  loading: boolean;
  submitting: boolean;
  onQueryChange: (query: string) => void;
  onSelectedArtifactChange: (key: string) => void;
  onDeploy: (confirmation: string, artifactKey: string) => Promise<void>;
}) {
  const appArtifacts = artifacts.filter((artifact) => artifact.app === app);
  const options = appArtifacts.filter((artifact) => catalogMatches([artifact.version, artifact.key], query));
  const selectedArtifact = appArtifacts.find((artifact) => artifact.key === selectedArtifactKey) ?? appArtifacts[0];
  const activeArtifactKey = selectedArtifact?.key ?? "";
  const name = frontendAppName(app);

  return (
    <div className="flex min-w-0 flex-col gap-4 rounded-lg border border-border/60 bg-background/30 p-4">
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
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Version, branch, or S3 key"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <label htmlFor={`${app}-artifact`} className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Artifact version</label>
      <Select
        value={activeArtifactKey || undefined}
        onValueChange={onSelectedArtifactChange}
        disabled={loading || !options.length || submitting}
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
        disabled={loading || !activeArtifactKey || submitting}
        onLaunch={(confirmation) => onDeploy(confirmation, activeArtifactKey)}
      />
    </div>
  );
}

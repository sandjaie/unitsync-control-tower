/**
 * File: web/src/lib/deploy-catalog.ts
 * Purpose: Browser-safe deploy catalog types and formatting helpers.
 * Consumers: web/src/components/deploy/backend-release-card.tsx, web/src/components/deploy/frontend-app-panel.tsx, web/src/components/deploy-launcher.tsx, web/src/hooks/use-deploy-catalog.ts, tests/deploy-catalog.test.ts
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

export type FrontendAppKey = "cac" | "platform";

export interface PublishedBuild {
  readonly version: string;
  readonly backendDigest: string;
  readonly migrateDigest: string;
  readonly pushedAt?: string;
}

/** Minimal artifact shape needed by catalog selection helpers. */
export interface CatalogArtifact {
  readonly key: string;
  readonly app: FrontendAppKey;
  readonly version: string | null;
  readonly builtAt: string | null;
}

export interface DeployCatalogResponse {
  readonly builds: PublishedBuild[];
  readonly buildsError: string | null;
  readonly artifacts: CatalogArtifact[];
  readonly artifactsError: string | null;
  readonly fetchedAt: string;
}

export const FRONTEND_APPS = ["cac", "platform"] as const satisfies readonly FrontendAppKey[];

export function frontendAppName(app: FrontendAppKey): string {
  return app === "cac" ? "Community Admin" : "Platform Admin";
}

export function formatUtcDate(value?: string): string {
  if (!value) return "time unavailable";
  return `${new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(value))} UTC`;
}

export function catalogMatches(values: Array<string | null | undefined>, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || values.some((value) => value?.toLowerCase().includes(needle));
}

/** Active backend release: explicit selection when still present, else newest. */
export function selectActiveBuild(
  builds: readonly PublishedBuild[],
  selectedVersion: string,
): PublishedBuild | undefined {
  return builds.find((build) => build.version === selectedVersion) ?? builds[0];
}

export function filterPublishedBuilds(
  builds: readonly PublishedBuild[],
  query: string,
): PublishedBuild[] {
  return builds.filter((build) => catalogMatches(
    [build.version, build.backendDigest, build.migrateDigest],
    query,
  ));
}

export function artifactsForApp(
  artifacts: readonly CatalogArtifact[],
  app: FrontendAppKey,
): CatalogArtifact[] {
  return artifacts.filter((artifact) => artifact.app === app);
}

export function filterAppArtifacts(
  artifacts: readonly CatalogArtifact[],
  app: FrontendAppKey,
  query: string,
): CatalogArtifact[] {
  return artifactsForApp(artifacts, app).filter((artifact) =>
    catalogMatches([artifact.version, artifact.key], query),
  );
}

/** Active frontend artifact: explicit selection when still present, else newest for app. */
export function selectActiveArtifact(
  artifacts: readonly CatalogArtifact[],
  app: FrontendAppKey,
  selectedKey: string,
): CatalogArtifact | undefined {
  const appArtifacts = artifactsForApp(artifacts, app);
  return appArtifacts.find((artifact) => artifact.key === selectedKey) ?? appArtifacts[0];
}

export function backendDeployLaunchArgs(buildVersion: string): {
  readonly action: "deploy";
  readonly buildVersion: string;
} {
  return { action: "deploy", buildVersion };
}

export function frontendDeployLaunchArgs(
  app: FrontendAppKey,
  artifactKey: string,
): {
  readonly action: `deploy-${FrontendAppKey}`;
  readonly artifactKey: string;
} {
  return { action: `deploy-${app}`, artifactKey };
}

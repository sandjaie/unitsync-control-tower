/**
 * File: web/src/lib/deploy-catalog.ts
 * Purpose: Browser-safe deploy catalog types and formatting helpers.
 * Consumers: web/src/components/deploy/backend-release-card.tsx, web/src/components/deploy/frontend-app-panel.tsx, web/src/components/deploy-launcher.tsx, web/src/hooks/use-deploy-catalog.ts
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import type { FrontendArtifactOption } from "@/lib/control-tower";
import { formatLocalDateTime } from "@/lib/format-local";

export type FrontendAppKey = "cac" | "platform";

export interface PublishedBuild {
  readonly version: string;
  readonly backendDigest: string;
  readonly migrateDigest: string;
  readonly pushedAt?: string;
}

export interface DeployCatalogResponse {
  readonly builds: PublishedBuild[];
  readonly buildsError: string | null;
  readonly artifacts: FrontendArtifactOption[];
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

export { formatLocalDateTime };

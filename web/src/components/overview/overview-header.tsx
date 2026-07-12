/**
 * File: web/src/components/overview/overview-header.tsx
 * Purpose: Header section for the live control overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { Activity } from "lucide-react";

import { RefreshButton } from "@/components/refresh-button";

export function OverviewHeader() {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-emerald-400">
          <Activity className="size-3.5" /> Live operations
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Control overview</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          One view of ECS, health probes, data services, deployed frontends, and the latest release.
        </p>
      </div>
      <RefreshButton />
    </div>
  );
}

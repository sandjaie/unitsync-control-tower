/**
 * File: web/src/components/overview/overview-header.tsx
 * Purpose: Header section for the live control overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

"use client";

import { useEffect, useState } from "react";
import { Activity } from "lucide-react";

import { RefreshButton } from "@/components/refresh-button";
import { formatDate, formatRelativeAge, snapshotAgeTone } from "@/lib/overview-format";
import { cn } from "@/lib/utils";

export function OverviewHeader({
  fetchedAt,
  region,
}: {
  readonly fetchedAt?: string | null;
  readonly region?: string;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const age = fetchedAt ? formatRelativeAge(fetchedAt, now) : null;
  const ageTone = snapshotAgeTone(fetchedAt, now);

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
      <div className="flex flex-wrap items-center gap-3">
        {age ? (
          <p
            className={cn(
              "text-xs",
              ageTone === "warn" ? "font-medium text-amber-400" : "text-muted-foreground",
            )}
            title={fetchedAt ? formatDate(fetchedAt) : undefined}
          >
            Updated {age}
            {region ? ` · ${region}` : null}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">Snapshot unavailable{region ? ` · ${region}` : null}</p>
        )}
        <RefreshButton />
      </div>
    </div>
  );
}

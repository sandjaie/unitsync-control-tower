/**
 * File: web/src/app/history/page.tsx
 * Purpose: Unified build and deployment history route.
 * Consumers: Next.js App Router
 * Feature: UnitSync control tower history page.
 */

import type { Metadata } from "next";
import { History } from "lucide-react";

import { HistoryTabs } from "@/components/history-tabs";
import { HISTORY_DEPLOY_MAX_ROWS, HISTORY_DEPLOY_SINCE_DAYS } from "@/lib/audit-records";
import { loadAudits } from "@/lib/control-tower";

export const metadata: Metadata = { title: "History" };
export const dynamic = "force-dynamic";

export default async function HistoryPage() {
  const audits = await loadAudits({
    sinceDays: HISTORY_DEPLOY_SINCE_DAYS,
    limit: HISTORY_DEPLOY_MAX_ROWS,
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-primary">
          <History className="size-3.5" /> Build and deploy records
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">History</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Review web console builds and the durable 30-day deployment audit trail.
        </p>
      </div>

      <HistoryTabs audits={audits} sinceDays={HISTORY_DEPLOY_SINCE_DAYS} />
    </div>
  );
}

/**
 * File: web/src/components/overview/overview-latest-operation.tsx
 * Purpose: Latest local audit operation card for the overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { AuditFact } from "@/components/overview/audit-fact";
import { StatusBadge } from "@/components/status-badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { loadOverview } from "@/lib/control-tower";
import { formatDate, formatRelativeAge } from "@/lib/overview-format";
import { latestOperationTone } from "@/lib/overview-status";

type LatestAudit = Awaited<ReturnType<typeof loadOverview>>["latestAudit"];

export function OverviewLatestOperation({ latestAudit }: { readonly latestAudit: LatestAudit }) {
  return (
    <Card className="border-border/70 bg-card/70">
      <CardHeader>
        <CardTitle>Latest operation</CardTitle>
        <CardDescription>Local immutable audit trail</CardDescription>
      </CardHeader>
      <CardContent>
        {latestAudit ? <LatestAuditSummary latestAudit={latestAudit} /> : <EmptyAudit />}
      </CardContent>
    </Card>
  );
}

function LatestAuditSummary({ latestAudit }: { readonly latestAudit: NonNullable<LatestAudit> }) {
  const release = latestAudit.sourceRefLabel ?? latestAudit.gitSha?.slice(0, 7) ?? "—";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-lg font-medium capitalize">{latestAudit.action}</p>
          <p className="text-xs text-muted-foreground" title={formatDate(latestAudit.timestamp)}>
            {formatRelativeAge(latestAudit.timestamp)}
          </p>
        </div>
        <StatusBadge tone={latestOperationTone(latestAudit.ok)}>
          {latestAudit.ok ? "Succeeded" : "Failed"}
        </StatusBadge>
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm">
        <AuditFact label="Operator" value={latestAudit.user} />
        <AuditFact label="Environment" value={latestAudit.env} />
        <AuditFact label="Release" value={release} mono />
      </div>
    </div>
  );
}

function EmptyAudit() {
  return <p className="text-sm text-muted-foreground">No audit records have been written on this machine.</p>;
}

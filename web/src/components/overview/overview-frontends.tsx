/**
 * File: web/src/components/overview/overview-frontends.tsx
 * Purpose: Frontend delivery card for S3 identity stamps and CloudFront status.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import { Cloud } from "lucide-react";

import { CopyValue } from "@/components/copy-value";
import { StatusBadge } from "@/components/status-badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { loadOverview } from "@/lib/control-tower";
import { formatDate, frontendAppLabel } from "@/lib/overview-format";

type OverviewStatus = Awaited<ReturnType<typeof loadOverview>>["status"];
type FrontendStatus = NonNullable<OverviewStatus>["frontends"][number];

export function OverviewFrontends({ status }: { readonly status: OverviewStatus }) {
  return (
    <Card className="border-border/70 bg-card/70">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Cloud className="size-4 text-emerald-400" />
          <CardTitle>Frontend delivery</CardTitle>
        </div>
        <CardDescription>S3 identity stamps and CloudFront propagation</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        {status?.frontends.length ? (
          status.frontends.map((frontend) => <FrontendCard key={frontend.key} frontend={frontend} />)
        ) : (
          <p className="col-span-2 text-sm text-muted-foreground">No frontend delivery data available.</p>
        )}
      </CardContent>
    </Card>
  );
}

function FrontendCard({ frontend }: { readonly frontend: FrontendStatus }) {
  const tone = frontend.error
    ? "fail"
    : frontend.cloudfront.enabled === false
      ? "warn"
      : "ok";

  return (
    <div className="rounded-lg border border-border/70 bg-background/35 p-4">
      <div className="mb-4 flex items-center justify-between">
        <p className="font-medium">{frontendAppLabel(frontend.key)}</p>
        <StatusBadge tone={tone}>
          {frontend.cloudfront.invalidating ? "Invalidating" : (frontend.cloudfront.status ?? "Unknown")}
        </StatusBadge>
      </div>
      {frontend.version ? (
        <CopyValue value={frontend.version} className="text-xs text-foreground" />
      ) : (
        <p className="font-mono text-xs text-muted-foreground">Not stamped</p>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        {frontend.lastModified ? formatDate(frontend.lastModified) : "No deployment timestamp"}
      </p>
    </div>
  );
}

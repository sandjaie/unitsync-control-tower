/**
 * File: web/src/components/overview/metric-card.tsx
 * Purpose: Compact linked summary metric card for the control overview dashboard.
 * Consumers: web/src/components/overview/overview-metrics.tsx
 * Feature: UnitSync control tower overview.
 */

import Link from "next/link";
import type { ReactNode } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { STATUS_TONE_MARK, type StatusTone } from "@/lib/overview-status";
import { cn } from "@/lib/utils";

export function MetricCard({
  label,
  value,
  detail,
  tone,
  href,
  mono = false,
}: {
  label: string;
  value: ReactNode;
  detail: ReactNode;
  tone: StatusTone;
  href: string;
  mono?: boolean;
}) {
  const mark = STATUS_TONE_MARK[tone];

  return (
    <Link href={href} className="group block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Card className="h-full border-border/70 bg-card/70 transition-colors group-hover:border-border group-hover:bg-card">
        <CardContent className="flex flex-col gap-1.5 px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
            <span
              className={cn(
                "size-2 shrink-0",
                mark.className,
                tone === "ok" && "shadow-[0_0_12px_theme(colors.emerald.400)]",
                tone === "fail" && "shadow-[0_0_12px_theme(colors.red.400)]",
              )}
              aria-label={mark.label}
              title={mark.label}
            />
          </div>
          <div className={cn("text-xl font-semibold leading-tight", mono ? "font-mono text-sm normal-case" : "capitalize")}>
            {value}
          </div>
          <div className="text-xs leading-snug text-muted-foreground">{detail}</div>
        </CardContent>
      </Card>
    </Link>
  );
}

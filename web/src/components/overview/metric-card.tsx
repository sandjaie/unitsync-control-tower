/**
 * File: web/src/components/overview/metric-card.tsx
 * Purpose: Linked summary metric card for the control overview dashboard.
 * Consumers: web/src/components/overview/overview-metrics.tsx
 * Feature: UnitSync control tower overview.
 */

import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Card, CardContent } from "@/components/ui/card";
import type { StatusTone } from "@/lib/overview-status";
import { cn } from "@/lib/utils";

const toneMark: Record<StatusTone, { className: string; label: string }> = {
  ok: { className: "rounded-full bg-emerald-400 shadow-[0_0_12px_theme(colors.emerald.400)]", label: "healthy" },
  warn: { className: "rotate-45 rounded-[1px] bg-amber-400", label: "needs attention" },
  fail: { className: "rounded-full bg-red-400 shadow-[0_0_12px_theme(colors.red.400)]", label: "failed" },
};

export function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
  tone,
  href,
  mono = false,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  detail: ReactNode;
  tone: StatusTone;
  href: string;
  mono?: boolean;
}) {
  const mark = toneMark[tone];

  return (
    <Link href={href} className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Card className="h-full border-border/70 bg-card/70 transition-colors group-hover:border-border group-hover:bg-card">
        <CardContent className="pt-6">
          <div className="mb-5 flex items-center justify-between">
            <div className="rounded-md border border-border bg-background/50 p-2">
              <Icon className="size-4 text-muted-foreground" />
            </div>
            <span className={cn("size-2", mark.className)} aria-label={mark.label} title={mark.label} />
          </div>
          <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
          <div className={cn("mt-2 text-2xl font-semibold", mono && "font-mono text-lg normal-case")}>{value}</div>
          <div className="mt-1 text-xs text-muted-foreground">{detail}</div>
        </CardContent>
      </Card>
    </Link>
  );
}

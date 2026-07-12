/**
 * File: web/src/components/overview/metric-card.tsx
 * Purpose: Summary metric card for the control overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

import type { LucideIcon } from "lucide-react";

import { Card, CardContent } from "@/components/ui/card";

export function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
  ok,
  mono = false,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  detail: string;
  ok: boolean;
  mono?: boolean;
}) {
  return (
    <Card className="border-border/70 bg-card/70">
      <CardContent className="pt-6">
        <div className="mb-5 flex items-center justify-between">
          <div className="rounded-md border border-border bg-background/50 p-2">
            <Icon className="size-4 text-muted-foreground" />
          </div>
          <span className={`size-2 rounded-full ${ok ? "bg-emerald-400 shadow-[0_0_12px_theme(colors.emerald.400)]" : "bg-amber-400"}`} />
        </div>
        <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
        <p className={`mt-2 text-2xl font-semibold ${mono ? "font-mono normal-case" : "capitalize"}`}>{value}</p>
        <p className="mt-1 truncate text-xs text-muted-foreground">{detail}</p>
      </CardContent>
    </Card>
  );
}

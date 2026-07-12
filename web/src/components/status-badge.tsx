/**
 * File: web/src/components/status-badge.tsx
 * Purpose: Shared status chip with three-tier tone (ok / warn / fail).
 * Consumers: web/src/components/build-history.tsx, web/src/components/deploy-history.tsx, web/src/components/doctor-checklist.tsx, web/src/components/latest-build.tsx, web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-frontends.tsx, web/src/components/overview/overview-latest-operation.tsx
 * Feature: UnitSync control tower web console.
 */

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { StatusTone } from "@/lib/overview-status";

const toneStyles: Record<StatusTone, { badge: string; mark: string; label: string }> = {
  ok: {
    badge: "border-emerald-500/25 bg-emerald-500/8 text-emerald-300",
    mark: "rounded-full bg-emerald-400",
    label: "healthy",
  },
  warn: {
    badge: "border-amber-500/25 bg-amber-500/8 text-amber-300",
    mark: "rotate-45 rounded-[1px] bg-amber-400",
    label: "needs attention",
  },
  fail: {
    badge: "border-red-500/25 bg-red-500/8 text-red-300",
    mark: "rounded-full bg-red-400",
    label: "failed",
  },
};

export function StatusBadge({
  tone,
  ok,
  children,
  className,
}: {
  tone?: StatusTone;
  ok?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const resolved: StatusTone = tone ?? (ok === false ? "warn" : "ok");
  const styles = toneStyles[resolved];

  return (
    <Badge
      variant="outline"
      aria-label={styles.label}
      className={cn("gap-1.5 font-normal", styles.badge, className)}
    >
      <span className={cn("size-1.5 shrink-0", styles.mark)} aria-hidden />
      {children}
    </Badge>
  );
}

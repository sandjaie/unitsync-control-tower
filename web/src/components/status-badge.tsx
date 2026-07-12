/**
 * File: web/src/components/status-badge.tsx
 * Purpose: Shared status chip with three-tier tone (ok / warn / fail).
 * Consumers: web/src/components/build-history.tsx, web/src/components/deploy-history.tsx, web/src/components/doctor-checklist.tsx, web/src/components/latest-build.tsx, web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-frontends.tsx, web/src/components/overview/overview-latest-operation.tsx
 * Feature: UnitSync control tower web console.
 */

import { Badge } from "@/components/ui/badge";
import { STATUS_TONE_MARK, resolveStatusTone, type StatusTone } from "@/lib/overview-status";
import { cn } from "@/lib/utils";

const toneBadge: Record<StatusTone, string> = {
  ok: "border-emerald-500/25 bg-emerald-500/8 text-emerald-300",
  warn: "border-amber-500/25 bg-amber-500/8 text-amber-300",
  fail: "border-red-500/25 bg-red-500/8 text-red-300",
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
  const resolved = resolveStatusTone(tone, ok);
  const mark = STATUS_TONE_MARK[resolved];

  return (
    <Badge
      variant="outline"
      className={cn("gap-1.5 font-normal", toneBadge[resolved], className)}
    >
      <span className={cn("size-1.5 shrink-0", mark.className)} aria-hidden />
      <span className="sr-only">{mark.label}: </span>
      {children}
    </Badge>
  );
}

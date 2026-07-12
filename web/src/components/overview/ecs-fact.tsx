/**
 * File: web/src/components/overview/ecs-fact.tsx
 * Purpose: Service-configuration fact row for the control overview dashboard.
 * Consumers: web/src/components/overview/overview-service-config.tsx
 * Feature: UnitSync control tower overview.
 */

import { CopyValue } from "@/components/copy-value";

export function EcsFact({
  label,
  value,
  ok,
  copyable = false,
  copyValue,
}: {
  label: string;
  value: string;
  ok?: boolean;
  copyable?: boolean;
  copyValue?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-3 first:pt-0 last:pb-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex min-w-0 items-center gap-2">
        {ok !== undefined ? (
          <span
            className={`size-1.5 shrink-0 rounded-full ${ok ? "bg-emerald-400" : "bg-amber-400"}`}
            aria-label={ok ? "enabled" : "disabled"}
          />
        ) : null}
        {copyable ? (
          <CopyValue value={copyValue ?? value} display={value} className="justify-end text-xs text-foreground" />
        ) : (
          <p className="break-all text-right font-mono text-xs text-foreground">{value}</p>
        )}
      </div>
    </div>
  );
}

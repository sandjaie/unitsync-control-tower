/**
 * File: web/src/components/overview/ecs-fact.tsx
 * Purpose: Service-configuration fact row for the control overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

export function EcsFact({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-6 py-3 first:pt-0 last:pb-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex min-w-0 items-center gap-2">
        {ok !== undefined ? <span className={`size-1.5 shrink-0 rounded-full ${ok ? "bg-emerald-400" : "bg-amber-400"}`} /> : null}
        <p className="break-all text-right font-mono text-xs text-foreground">{value}</p>
      </div>
    </div>
  );
}

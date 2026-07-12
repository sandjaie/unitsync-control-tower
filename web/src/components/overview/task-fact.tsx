/**
 * File: web/src/components/overview/task-fact.tsx
 * Purpose: Runtime-task fact label/value display for the overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx
 * Feature: UnitSync control tower overview.
 */

export function TaskFact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] uppercase tracking-[0.1em] text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-[11px] text-foreground">{value}</p>
    </div>
  );
}

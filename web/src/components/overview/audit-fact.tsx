/**
 * File: web/src/components/overview/audit-fact.tsx
 * Purpose: Label/value fact tile for latest-operation audit details.
 * Consumers: web/src/components/overview/overview-latest-operation.tsx
 * Feature: UnitSync control tower overview.
 */

export function AuditFact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-md border border-border/60 bg-background/30 p-3">
      <p className="text-xs uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`mt-1 truncate text-sm ${mono ? "font-mono" : ""}`}>{value}</p>
    </div>
  );
}

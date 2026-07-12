/**
 * File: web/src/components/deploy/digest.tsx
 * Purpose: Compact immutable image digest display for deploy release cards.
 * Consumers: web/src/components/deploy/backend-release-card.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

export function Digest({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="truncate font-mono text-xs" title={value}>{value}</p>
    </div>
  );
}

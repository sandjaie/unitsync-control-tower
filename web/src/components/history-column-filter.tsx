/**
 * File: web/src/components/history-column-filter.tsx
 * Purpose: Shared table-column search input for history views.
 * Consumers: web/src/components/build-history.tsx, web/src/components/deploy-history.tsx
 * Feature: UnitSync control tower history page.
 */

import { Input } from "@/components/ui/input";

export function HistoryColumnFilter({
  label,
  value,
  onChange,
  placeholder,
  className,
  inputClassName,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
  inputClassName?: string;
}) {
  return (
    <div className={`flex flex-col gap-2 ${className ?? ""}`.trim()}>
      <span>{label}</span>
      <Input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={`Filter by ${label.toLowerCase()}`}
        autoComplete="off"
        spellCheck={false}
        className={`h-8 w-full font-normal ${inputClassName ?? ""}`.trim()}
      />
    </div>
  );
}

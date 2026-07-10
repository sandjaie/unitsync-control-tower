/**
 * File: web/src/lib/format-local.ts
 * Purpose: Shared local date and time formatting for web views.
 * Consumers: web/src/components/build-history.tsx, web/src/components/deploy-history.tsx
 * Feature: UnitSync control tower history page.
 */

export function formatLocalDate(value: string): string {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(value));
}

export function formatLocalTime(value: string): string {
  return new Intl.DateTimeFormat("en", { timeStyle: "medium" }).format(new Date(value));
}

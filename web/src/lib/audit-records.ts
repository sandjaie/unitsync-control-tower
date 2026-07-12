/**
 * File: web/src/lib/audit-records.ts
 * Purpose: Pure audit-log parse/select helpers shared by control-tower and tests.
 * Consumers: web/src/app/history/page.tsx, web/src/components/build-history.tsx, web/src/components/deploy-history.tsx, web/src/lib/control-tower.ts, tests/audit-records.test.ts
 * Feature: UnitSync control tower deploy history filters.
 */

import type { AuditRecord } from "../../../dist/backend/src/audit.js";

/** History page deploy-audit window. */
export const HISTORY_DEPLOY_SINCE_DAYS = 30;

/** History page deploy-audit row cap so SSR props stay bounded. */
export const HISTORY_DEPLOY_MAX_ROWS = 200;

export type AuditSelectOptions =
  | { readonly limit: number; readonly sinceDays?: undefined }
  | { readonly sinceDays: number; readonly limit?: number };

export function parseAuditLogLines(content: string): AuditRecord[] {
  if (!content.trim()) return [];
  return content
    .trim()
    .split("\n")
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as AuditRecord];
      } catch {
        return [];
      }
    });
}

/**
 * Select audits from an append-only log (oldest → newest lines).
 * Limit-only: parse only the last `limit` lines.
 * sinceDays: walk newest-first until past the cutoff, then optionally cap with `limit`.
 */
export function selectAuditsFromLog(
  content: string,
  options: AuditSelectOptions,
  nowMs: number = Date.now(),
): AuditRecord[] {
  const lines = content.trim() ? content.trim().split("\n") : [];

  if (options.sinceDays == null) {
    return parseAuditLogLines(lines.slice(-options.limit).join("\n")).reverse();
  }

  const cutoff = nowMs - options.sinceDays * 86_400_000;
  const selected: AuditRecord[] = [];
  const max = options.limit ?? Number.POSITIVE_INFINITY;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line == null) continue;
    let record: AuditRecord;
    try {
      record = JSON.parse(line) as AuditRecord;
    } catch {
      continue;
    }
    const timestamp = Date.parse(record.timestamp);
    if (Number.isNaN(timestamp)) continue;
    if (timestamp < cutoff) break;
    selected.push(record);
    if (selected.length >= max) break;
  }
  return selected;
}

export function matchesFilter(haystack: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || haystack.toLowerCase().includes(needle);
}

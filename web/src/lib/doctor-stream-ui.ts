/**
 * File: web/src/lib/doctor-stream-ui.ts
 * Purpose: Pure helpers for applying Doctor NDJSON events to checklist rows.
 * Consumers: web/src/components/doctor-checklist.tsx, tests/doctor-stream-ui.test.ts
 * Feature: UnitSync control tower doctor streaming.
 */

export type DoctorRowStatus = "pending" | "ok" | "fail" | "skipped";

export interface DoctorRow {
  readonly name: string;
  status: DoctorRowStatus;
  detail: string;
}

export type DoctorUiEvent =
  | { type: "check"; name: string; ok: boolean; detail: string }
  | { type: "done"; ok: boolean; env: string; error?: string };

export function pendingDoctorRows(checkNames: readonly string[]): DoctorRow[] {
  return checkNames.map((name) => ({ name, status: "pending" as const, detail: "Waiting…" }));
}

export function applyDoctorStreamEvent(rows: readonly DoctorRow[], event: DoctorUiEvent): DoctorRow[] {
  if (event.type === "check") {
    return rows.map((row) =>
      row.name === event.name
        ? { ...row, status: event.ok ? "ok" : "fail", detail: event.detail }
        : row,
    );
  }

  const skipDetail = event.error
    ? "Skipped after stream error"
    : rows.some((row) => row.name === "credentials" && row.status === "fail")
      ? "Skipped after credentials failure"
      : "Skipped";

  return rows.map((row) =>
    row.status === "pending" ? { ...row, status: "skipped", detail: skipDetail } : row,
  );
}

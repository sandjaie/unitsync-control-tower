/**
 * File: tests/doctor-stream-ui.test.ts
 * Purpose: Cover Doctor checklist row updates for check/done NDJSON events.
 * Consumers: npm test
 * Feature: UnitSync control tower doctor streaming.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  applyDoctorStreamEvent,
  pendingDoctorRows,
} from "../web/src/lib/doctor-stream-ui.js";

describe("applyDoctorStreamEvent", () => {
  it("updates a check row and skips remaining pending rows on done", () => {
    let rows = pendingDoctorRows(["credentials", "ecr", "service"]);
    rows = applyDoctorStreamEvent(rows, {
      type: "check",
      name: "credentials",
      ok: true,
      detail: "account ok",
    });
    rows = applyDoctorStreamEvent(rows, {
      type: "check",
      name: "ecr",
      ok: false,
      detail: "denied",
    });
    rows = applyDoctorStreamEvent(rows, { type: "done", ok: false, env: "staging", error: "boom" });
    assert.deepEqual(rows.map((row) => row.status), ["ok", "fail", "skipped"]);
    assert.match(rows[2]?.detail ?? "", /stream error/);
  });

  it("skips remaining rows after credentials failure without requiring error", () => {
    let rows = pendingDoctorRows(["credentials", "ecr"]);
    rows = applyDoctorStreamEvent(rows, {
      type: "check",
      name: "credentials",
      ok: false,
      detail: "expired",
    });
    rows = applyDoctorStreamEvent(rows, { type: "done", ok: false, env: "staging" });
    assert.deepEqual(rows.map((row) => row.status), ["fail", "skipped"]);
    assert.match(rows[1]?.detail ?? "", /credentials failure/);
  });
});

/**
 * File: tests/audit-records.test.ts
 * Purpose: Cover audit log select (limit vs sinceDays) and history filter matching.
 * Consumers: npm test
 * Feature: UnitSync control tower deploy history filters.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  matchesFilter,
  parseAuditLogLines,
  selectAuditsFromLog,
} from "../web/src/lib/audit-records.js";

const now = Date.parse("2026-07-11T12:00:00.000Z");

function line(timestamp: string, action = "deploy") {
  return JSON.stringify({
    timestamp,
    user: "op",
    env: "staging",
    action,
    ok: true,
  });
}

describe("selectAuditsFromLog", () => {
  it("limit-only parses only the newest N lines and returns newest-first", () => {
    const content = [
      line("2026-07-01T00:00:00.000Z"),
      "not-json",
      line("2026-07-02T00:00:00.000Z"),
      line("2026-07-03T00:00:00.000Z"),
    ].join("\n");
    const rows = selectAuditsFromLog(content, { limit: 2 }, now);
    assert.deepEqual(
      rows.map((row) => row.timestamp),
      ["2026-07-03T00:00:00.000Z", "2026-07-02T00:00:00.000Z"],
    );
  });

  it("sinceDays keeps in-window rows newest-first and stops at the cutoff", () => {
    const content = [
      line("2026-06-01T00:00:00.000Z"),
      line("2026-06-20T00:00:00.000Z"),
      line("2026-07-01T00:00:00.000Z"),
      line("2026-07-10T00:00:00.000Z"),
    ].join("\n");
    const rows = selectAuditsFromLog(content, { sinceDays: 30 }, now);
    assert.deepEqual(
      rows.map((row) => row.timestamp),
      ["2026-07-10T00:00:00.000Z", "2026-07-01T00:00:00.000Z", "2026-06-20T00:00:00.000Z"],
    );
  });

  it("sinceDays honors an optional limit cap", () => {
    const content = [
      line("2026-07-01T00:00:00.000Z"),
      line("2026-07-05T00:00:00.000Z"),
      line("2026-07-10T00:00:00.000Z"),
    ].join("\n");
    const rows = selectAuditsFromLog(content, { sinceDays: 30, limit: 2 }, now);
    assert.deepEqual(
      rows.map((row) => row.timestamp),
      ["2026-07-10T00:00:00.000Z", "2026-07-05T00:00:00.000Z"],
    );
  });

  it("skips malformed lines and invalid timestamps under sinceDays", () => {
    const content = [
      line("2026-07-09T00:00:00.000Z"),
      "broken",
      '{"timestamp":"not-a-date","user":"op","env":"staging","action":"deploy","ok":true}',
      line("2026-07-10T00:00:00.000Z"),
    ].join("\n");
    const rows = selectAuditsFromLog(content, { sinceDays: 30 }, now);
    assert.deepEqual(
      rows.map((row) => row.timestamp),
      ["2026-07-10T00:00:00.000Z", "2026-07-09T00:00:00.000Z"],
    );
  });

  it("returns an empty list for empty content", () => {
    assert.deepEqual(selectAuditsFromLog("", { limit: 5 }, now), []);
    assert.deepEqual(parseAuditLogLines(""), []);
  });
});

describe("matchesFilter", () => {
  it("passes all rows for an empty or whitespace query", () => {
    assert.equal(matchesFilter("Succeeded", ""), true);
    assert.equal(matchesFilter("Succeeded", "   "), true);
  });

  it("matches case-insensitively after trim", () => {
    assert.equal(matchesFilter("Backend service", "  BACK "), true);
    assert.equal(matchesFilter("Backend service", "frontend"), false);
  });
});

/**
 * File: tests/overview-format.test.ts
 * Purpose: Cover overview relative age, version commit extraction, and app labels.
 * Consumers: npm test
 * Feature: UnitSync control tower overview.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  STALE_AFTER_MS,
  formatRelativeAge,
  frontendAppLabel,
  imageShortCommit,
  shortCommitFromVersion,
  snapshotAgeTone,
} from "../web/src/lib/overview-format.js";

describe("formatRelativeAge", () => {
  it("formats minutes and marks stale after five minutes", () => {
    const now = Date.parse("2026-07-12T12:00:00Z");
    assert.equal(formatRelativeAge("2026-07-12T11:59:30Z", now), "just now");
    assert.equal(formatRelativeAge("2026-07-12T11:07:00Z", now), "53 min ago");
    assert.equal(snapshotAgeTone("2026-07-12T11:56:00Z", now), "ok");
    assert.equal(snapshotAgeTone("2026-07-12T11:54:59Z", now), "warn");
    assert.equal(STALE_AFTER_MS, 5 * 60 * 1000);
  });
});

describe("shortCommitFromVersion", () => {
  it("extracts the .g commit from UnitSync version tags", () => {
    assert.equal(shortCommitFromVersion("0.15.0-develop.g705051c"), "705051c");
    assert.equal(shortCommitFromVersion("1.4.0-develop.gabc1234"), "abc1234");
    assert.equal(shortCommitFromVersion("1.0.0"), null);
  });
});

describe("imageShortCommit", () => {
  it("prefers image.sha and falls back to the version tag", () => {
    assert.equal(imageShortCommit({ sha: "abcdef012345", tag: "0.15.0-develop.g705051c" }), "abcdef0");
    assert.equal(imageShortCommit({ sha: null, tag: "0.15.0-develop.g705051c" }), "705051c");
    assert.equal(imageShortCommit({ sha: null, tag: null }), "—");
  });
});

describe("frontendAppLabel", () => {
  it("uppercases CAC and title-cases other keys", () => {
    assert.equal(frontendAppLabel("cac"), "CAC");
    assert.equal(frontendAppLabel("platform"), "Platform");
  });
});

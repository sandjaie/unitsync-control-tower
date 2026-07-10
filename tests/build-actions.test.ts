/**
 * File: tests/build-actions.test.ts
 * Purpose: Cover build-action predicates and latest-build selection.
 * Consumers: npm test
 * Feature: UnitSync control tower history page.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterBuildRuns, isBuildAction, latestBuildRun } from "../web/src/lib/build-actions.js";

describe("isBuildAction", () => {
  it("accepts backend and frontend build actions", () => {
    assert.equal(isBuildAction("build"), true);
    assert.equal(isBuildAction("build-cac"), true);
    assert.equal(isBuildAction("build-platform"), true);
  });
  it("rejects deploy and maintenance actions", () => {
    assert.equal(isBuildAction("deploy"), false);
    assert.equal(isBuildAction("deploy-cac"), false);
    assert.equal(isBuildAction("migrate"), false);
    assert.equal(isBuildAction("rollback"), false);
  });
});

describe("latestBuildRun", () => {
  it("returns the first build* run in newest-first order and ignores deploys", () => {
    const runs = [
      { action: "deploy", id: "1" },
      { action: "build-cac", id: "2" },
      { action: "build", id: "3" },
    ];
    assert.equal(latestBuildRun(runs)?.id, "2");
  });
  it("returns null when only non-build runs exist", () => {
    assert.equal(latestBuildRun([{ action: "deploy", id: "1" }]), null);
  });
});

describe("filterBuildRuns", () => {
  it("keeps only build* actions in order", () => {
    const runs = [
      { action: "build", id: "a" },
      { action: "deploy", id: "b" },
      { action: "build-platform", id: "c" },
    ];
    assert.deepEqual(filterBuildRuns(runs).map((r) => r.id), ["a", "c"]);
  });
});

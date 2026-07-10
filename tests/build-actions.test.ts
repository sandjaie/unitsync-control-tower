/**
 * File: tests/build-actions.test.ts
 * Purpose: Cover build-action predicates and latest-build selection.
 * Consumers: npm test
 * Feature: UnitSync control tower history page.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterBuildRuns,
  isBuildAction,
  latestBuildRun,
  resolveLatestBuildSelection,
} from "../web/src/lib/build-actions.js";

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

describe("resolveLatestBuildSelection", () => {
  const deploy = { action: "deploy", id: "deploy-1" };
  const latest = { action: "build-cac", id: "build-2" };
  const older = { action: "build", id: "build-1" };
  const runs = [deploy, latest, older];

  it("selects the latest build when nothing or a non-build is selected", () => {
    assert.equal(resolveLatestBuildSelection(runs, null)?.id, "build-2");
    assert.equal(resolveLatestBuildSelection(runs, deploy)?.id, "build-2");
  });

  it("advances a listed older build to the latest build", () => {
    assert.equal(resolveLatestBuildSelection(runs, older)?.id, "build-2");
  });

  it("preserves a just-launched build absent from the stale run list", () => {
    const launched = { action: "build-platform", id: "build-3" };
    assert.equal(resolveLatestBuildSelection(runs, launched), launched);
  });
});

/**
 * File: tests/overview-status.test.ts
 * Purpose: Cover overview severity tones, failing probe paths, and digest match.
 * Consumers: npm test
 * Feature: UnitSync control tower overview.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ecsServiceTone,
  failingProbePaths,
  latestOperationTone,
  probesTone,
  resolveStatusTone,
  shouldPauseOverviewRefresh,
  taskImageRelation,
  taskMatchesDeployed,
} from "../web/src/lib/overview-status.js";

describe("resolveStatusTone", () => {
  it("lets tone win and maps ok:false to fail", () => {
    assert.equal(resolveStatusTone("warn", false), "warn");
    assert.equal(resolveStatusTone(undefined, false), "fail");
    assert.equal(resolveStatusTone(undefined, true), "ok");
    assert.equal(resolveStatusTone(undefined, undefined), "ok");
  });
});

describe("ecsServiceTone", () => {
  it("maps capacity and rollout to ok/warn/fail", () => {
    assert.equal(ecsServiceTone({ running: 1, desired: 1, pending: 0, rollout: "COMPLETED" }), "ok");
    assert.equal(ecsServiceTone({ running: 0, desired: 1, pending: 1, rollout: "IN_PROGRESS" }), "warn");
    assert.equal(ecsServiceTone({ running: 1, desired: 1, pending: 0, rollout: "FAILED" }), "fail");
    assert.equal(ecsServiceTone({ running: 1, desired: 1, pending: 0, rollout: "STOPPED" }), "fail");
    assert.equal(ecsServiceTone(null), "warn");
  });
});

describe("probesTone and failingProbePaths", () => {
  it("fails when any probe is down and lists those paths", () => {
    const results = [
      { path: "healthz", ok: true },
      { path: "readyz", ok: false },
    ];
    assert.equal(probesTone({ ok: false, results }), "fail");
    assert.deepEqual(failingProbePaths(results), ["/readyz"]);
    assert.equal(probesTone({ ok: true, results: [{ path: "healthz", ok: true }] }), "ok");
    assert.equal(probesTone({ ok: true, results: [] }), "warn");
  });
});

describe("latestOperationTone", () => {
  it("maps audit ok to tone", () => {
    assert.equal(latestOperationTone(true), "ok");
    assert.equal(latestOperationTone(false), "fail");
    assert.equal(latestOperationTone(undefined), "warn");
  });
});

describe("taskImageRelation", () => {
  it("distinguishes match, mismatch, and unknown", () => {
    const digest = "sha256:abc";
    assert.equal(taskImageRelation(digest, digest), "match");
    assert.equal(taskImageRelation("sha256:other", digest), "mismatch");
    assert.equal(taskImageRelation(null, digest), "unknown");
    assert.equal(taskImageRelation(digest, null), "unknown");
    assert.equal(taskMatchesDeployed(digest, digest), true);
    assert.equal(taskMatchesDeployed(null, digest), false);
  });
});

describe("shouldPauseOverviewRefresh", () => {
  it("pauses when the tab is hidden or a run is active", () => {
    assert.equal(shouldPauseOverviewRefresh({ hidden: true, runs: [] }), true);
    assert.equal(shouldPauseOverviewRefresh({ hidden: false, runs: [{ status: "running" }] }), true);
    assert.equal(shouldPauseOverviewRefresh({ hidden: false, runs: [{ status: "succeeded" }] }), false);
  });
});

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
  taskMatchesDeployed,
} from "../web/src/lib/overview-status.js";

describe("ecsServiceTone", () => {
  it("maps capacity and rollout to ok/warn/fail", () => {
    assert.equal(ecsServiceTone({ running: 1, desired: 1, pending: 0, rollout: "COMPLETED" }), "ok");
    assert.equal(ecsServiceTone({ running: 0, desired: 1, pending: 1, rollout: "IN_PROGRESS" }), "warn");
    assert.equal(ecsServiceTone({ running: 1, desired: 1, pending: 0, rollout: "FAILED" }), "fail");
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
  });
});

describe("latestOperationTone", () => {
  it("maps audit ok to tone", () => {
    assert.equal(latestOperationTone(true), "ok");
    assert.equal(latestOperationTone(false), "fail");
    assert.equal(latestOperationTone(undefined), "warn");
  });
});

describe("taskMatchesDeployed", () => {
  it("compares digests", () => {
    const digest = "sha256:abc";
    assert.equal(taskMatchesDeployed(digest, digest), true);
    assert.equal(taskMatchesDeployed("sha256:other", digest), false);
    assert.equal(taskMatchesDeployed(null, digest), false);
  });
});

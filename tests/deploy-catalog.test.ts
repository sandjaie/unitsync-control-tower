/**
 * File: tests/deploy-catalog.test.ts
 * Purpose: Unit coverage for web deploy catalog selection/filter/launch helpers.
 * Consumers: npm test
 * Feature: UnitSync control tower deploy catalog lazy load.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  backendDeployLaunchArgs,
  catalogMatches,
  filterAppArtifacts,
  filterPublishedBuilds,
  frontendDeployLaunchArgs,
  selectActiveArtifact,
  selectActiveBuild,
  type CatalogArtifact,
  type PublishedBuild,
} from "../web/src/lib/deploy-catalog.js";

const builds: PublishedBuild[] = [
  {
    version: "v2",
    backendDigest: "sha256:bbbb",
    migrateDigest: "sha256:mmmm",
  },
  {
    version: "v1",
    backendDigest: "sha256:aaaa",
    migrateDigest: "sha256:nnnn",
  },
];

const artifacts: CatalogArtifact[] = [
  { app: "cac", key: "cac/v2.tar.gz", version: "cac-v2", builtAt: "2026-07-01T00:00:00Z" },
  { app: "cac", key: "cac/v1.tar.gz", version: "cac-v1", builtAt: "2026-06-01T00:00:00Z" },
  { app: "platform", key: "platform/v1.tar.gz", version: "plat-v1", builtAt: "2026-06-15T00:00:00Z" },
];

describe("deploy catalog helpers", () => {
  it("matches catalog rows case-insensitively and treats blank queries as match-all", () => {
    assert.equal(catalogMatches(["Hello", "WORLD"], ""), true);
    assert.equal(catalogMatches(["Hello", "WORLD"], "  wor  "), true);
    assert.equal(catalogMatches(["Hello"], "zzz"), false);
  });

  it("selects the explicit backend release when present, otherwise the newest", () => {
    assert.equal(selectActiveBuild(builds, "v1")?.version, "v1");
    assert.equal(selectActiveBuild(builds, "")?.version, "v2");
    assert.equal(selectActiveBuild(builds, "missing")?.version, "v2");
  });

  it("filters backend releases by version or digest substrings", () => {
    assert.deepEqual(
      filterPublishedBuilds(builds, "v1").map((b) => b.version),
      ["v1"],
    );
    assert.deepEqual(
      filterPublishedBuilds(builds, "bbbb").map((b) => b.version),
      ["v2"],
    );
  });

  it("selects and filters frontend artifacts per app", () => {
    assert.equal(selectActiveArtifact(artifacts, "cac", "cac/v1.tar.gz")?.key, "cac/v1.tar.gz");
    assert.equal(selectActiveArtifact(artifacts, "cac", "")?.key, "cac/v2.tar.gz");
    assert.deepEqual(
      filterAppArtifacts(artifacts, "cac", "v1").map((a) => a.key),
      ["cac/v1.tar.gz"],
    );
    assert.deepEqual(
      filterAppArtifacts(artifacts, "platform", "").map((a) => a.key),
      ["platform/v1.tar.gz"],
    );
  });

  it("builds the launch payloads the Deploy launcher posts", () => {
    assert.deepEqual(backendDeployLaunchArgs("v2"), { action: "deploy", buildVersion: "v2" });
    assert.deepEqual(frontendDeployLaunchArgs("cac", "cac/v2.tar.gz"), {
      action: "deploy-cac",
      artifactKey: "cac/v2.tar.gz",
    });
    assert.deepEqual(frontendDeployLaunchArgs("platform", "platform/v1.tar.gz"), {
      action: "deploy-platform",
      artifactKey: "platform/v1.tar.gz",
    });
  });
});

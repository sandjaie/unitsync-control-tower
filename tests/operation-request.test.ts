/**
 * File: tests/operation-request.test.ts
 * Purpose: Cover web operation POST validators (origin, action, source, buildVersion, contract-migration flag).
 * Consumers: npm test
 * Feature: UnitSync control tower web operations.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isLoopbackHost,
  parseOperationPostBody,
  sameOrigin,
} from "../web/src/lib/operation-request.js";

describe("operation-request", () => {
  it("classifies only well-formed loopback Host values as local", () => {
    for (const host of ["127.0.0.1", "127.0.0.1:3000", "localhost", "localhost:3000", "[::1]", "[::1]:3000"]) {
      assert.equal(isLoopbackHost(host), true, host);
    }
    for (const host of [
      null,
      "",
      "evil.example",
      "evil.example:3000",
      "127.0.0.1.evil.com",
      "127.0.0.1:80@evil.example", // port-strip must reject non-numeric remainder
      "127.0.0.1:notaport",
      "[::1]evil.com", // junk after the bracket
      "::1", // unbracketed IPv6 never appears in a real Host header
    ]) {
      assert.equal(isLoopbackHost(host), false, String(host));
    }
  });

  it("accepts same-origin requests and rejects missing or mismatched origin", () => {
    assert.equal(
      sameOrigin(new Request("http://127.0.0.1:3000/api/operations", {
        headers: { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000" },
      })),
      true,
    );
    assert.equal(
      sameOrigin(new Request("http://127.0.0.1:3000/api/operations", {
        headers: { host: "127.0.0.1:3000" },
      })),
      false,
    );
    assert.equal(
      sameOrigin(new Request("http://127.0.0.1:3000/api/operations", {
        headers: { origin: "http://evil.example", host: "127.0.0.1:3000" },
      })),
      false,
    );
    // DNS-rebinding: Origin and Host match each other but are not loopback.
    assert.equal(
      sameOrigin(new Request("http://evil.example/api/operations", {
        headers: { origin: "http://evil.example", host: "evil.example" },
      })),
      false,
    );
    assert.equal(
      sameOrigin(new Request("http://localhost:3000/api/operations", {
        headers: { origin: "http://localhost:3000", host: "localhost:3000" },
      })),
      true,
    );
  });

  it("rejects source refs with shell/option-injection-shaped characters", () => {
    assert.deepEqual(
      parseOperationPostBody({ action: "build", source: { kind: "branch", name: "feat; rm -rf /" } }),
      { ok: false, error: "Unsupported UnitSync source ref.", status: 400 },
    );
    assert.deepEqual(
      parseOperationPostBody({ action: "build", source: { kind: "custom", value: "$(whoami)" } }),
      { ok: false, error: "Unsupported UnitSync source ref.", status: 400 },
    );
    assert.equal(
      parseOperationPostBody({ action: "build", source: { kind: "branch", name: "feature/web-console-1.0" } }).ok,
      true,
    );
  });

  it("rejects unsupported actions and bad source/buildVersion shapes", () => {
    assert.deepEqual(parseOperationPostBody({ action: "reboot" }), { ok: false, error: "Unsupported operation.", status: 400 });
    assert.deepEqual(
      parseOperationPostBody({ action: "deploy", source: { kind: "branch" } }),
      { ok: false, error: "Unsupported UnitSync source ref.", status: 400 },
    );
    assert.deepEqual(
      parseOperationPostBody({ action: "deploy", buildVersion: "not-a-version" }),
      { ok: false, error: "Unsupported published build version.", status: 400 },
    );
  });

  it("restricts allowContractMigrations to deploy/migrate with a buildVersion", () => {
    assert.deepEqual(
      parseOperationPostBody({ action: "build", allowContractMigrations: true, confirmation: "staging" }),
      { ok: false, error: "Contract-migration review applies only to backend deploy or migrate.", status: 400 },
    );
    assert.deepEqual(
      parseOperationPostBody({ action: "deploy", allowContractMigrations: true, confirmation: "staging" }),
      { ok: false, error: "Contract-migration deploy requires a published build version.", status: 400 },
    );
    const ok = parseOperationPostBody({
      action: "deploy",
      allowContractMigrations: true,
      confirmation: "staging",
      buildVersion: "1.2.3",
    });
    assert.equal(ok.ok, true);
    if (ok.ok && ok.value.kind === "start") {
      assert.equal(ok.value.action, "deploy");
      assert.equal(ok.value.buildVersion, "1.2.3");
      assert.equal(ok.value.allowContractMigrations, true);
    }
  });

  it("accepts a normal deploy body", () => {
    const ok = parseOperationPostBody({
      action: "deploy",
      confirmation: "staging",
      buildVersion: "2.0.0-rc.1",
      source: { kind: "develop" },
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.deepEqual(ok.value, {
        kind: "start",
        action: "deploy",
        confirmation: "staging",
        allowContractMigrations: false,
        buildVersion: "2.0.0-rc.1",
        source: { kind: "develop" },
      });
    }
  });

  it("parses abandon without requiring an action", () => {
    const ok = parseOperationPostBody({ abandon: true, confirmation: "staging" });
    assert.deepEqual(ok, { ok: true, value: { kind: "abandon", confirmation: "staging" } });
    const empty = parseOperationPostBody({ abandon: true });
    assert.deepEqual(empty, { ok: true, value: { kind: "abandon", confirmation: "" } });
    assert.equal(parseOperationPostBody({ abandon: "yes", action: "deploy", confirmation: "staging" }).ok, true);
    const ignored = parseOperationPostBody({ abandon: "yes", action: "deploy", confirmation: "staging" });
    assert.equal(ignored.ok, true);
    if (ignored.ok) assert.equal(ignored.value.kind, "start");
  });
});

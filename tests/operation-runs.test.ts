/**
 * File: tests/operation-runs.test.ts
 * Purpose: Cover web run manager confirmation, single-flight lock, interrupt/stale recovery, abandon, and log bounds.
 * Consumers: npm test
 * Feature: UnitSync control tower web operations.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  abandonActiveOperation,
  listOperationRuns,
  operationLog,
  setExecuteOperationForTests,
  setOperationTimingForTests,
  startOperation,
  type OperationRun,
} from "../web/src/lib/operation-run-manager.js";

const savedHome = process.env.UCT_HOME;

function uctHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "uct-web-runs-"));
  process.env.UCT_HOME = dir;
  return dir;
}

function writeStaleRunning(home: string, overrides: Partial<OperationRun> = {}): OperationRun {
  const runsDir = join(home, "web-runs");
  mkdirSync(runsDir, { recursive: true, mode: 0o700 });
  const id = overrides.id ?? `${Date.now()}-abcd1234`;
  const run: OperationRun = {
    id,
    action: "deploy",
    environment: "staging",
    status: "running",
    startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    heartbeatAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    pid: overrides.pid ?? 1,
    buildVersion: "1.2.3",
    ...overrides,
  };
  writeFileSync(join(runsDir, `${id}.json`), `${JSON.stringify(run, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(runsDir, `${id}.log`), "stale\n", { mode: 0o600 });
  return run;
}

beforeEach(() => {
  uctHome();
  setOperationTimingForTests(null);
  setExecuteOperationForTests(() => Promise.resolve());
});

afterEach(async () => {
  setExecuteOperationForTests(null);
  setOperationTimingForTests(null);
  if (savedHome !== undefined) process.env.UCT_HOME = savedHome;
  else delete process.env.UCT_HOME;
  await delay(20);
});

describe("operation-runs", () => {
  it("rejects confirmation that is not exactly staging", () => {
    assert.throws(() => startOperation("deploy", "Staging", undefined, undefined, "1.0.0"), /Type staging exactly/);
  });

  it("starts a run and blocks a second concurrent start", async () => {
    let release!: () => void;
    setExecuteOperationForTests(() => new Promise<void>((resolve) => { release = resolve; }));
    const first = startOperation("deploy", "staging", undefined, undefined, "1.0.0");
    assert.equal(first.status, "running");
    assert.throws(() => startOperation("migrate", "staging", undefined, undefined, "1.0.0"), /already in progress/);
    release();
    await delay(10);
  });

  it("reconciles a running run whose pid is dead", () => {
    const home = process.env.UCT_HOME!;
    writeStaleRunning(home, { pid: 2_147_483_647, heartbeatAt: new Date().toISOString() });
    const runs = listOperationRuns();
    assert.equal(runs[0]?.status, "failed");
    assert.match(runs[0]?.error ?? "", /exited before completion/);
  });

  it("lists up to 50 recent runs by default", () => {
    const home = process.env.UCT_HOME!;
    for (let index = 0; index < 55; index += 1) {
      writeStaleRunning(home, {
        id: `${1_700_000_000_000 + index}-abcd1234`,
        status: "succeeded",
        finishedAt: new Date(1_700_000_000_000 + index).toISOString(),
      });
    }

    const runs = listOperationRuns();

    assert.equal(runs.length, 50);
    assert.equal(runs[0]?.id, "1700000000054-abcd1234");
  });

  it("reconciles a running run with a live pid but stale heartbeat when not in-flight", () => {
    const home = process.env.UCT_HOME!;
    writeStaleRunning(home, {
      pid: process.pid,
      heartbeatAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    });
    const runs = listOperationRuns();
    assert.equal(runs[0]?.status, "failed");
    assert.match(runs[0]?.error ?? "", /stale|heartbeat|abandoned/i);
  });

  it("lets a new start proceed after a stale running run is reconciled", () => {
    const home = process.env.UCT_HOME!;
    writeStaleRunning(home, {
      pid: process.pid,
      heartbeatAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    });
    const next = startOperation("deploy", "staging", undefined, undefined, "9.9.9");
    assert.equal(next.status, "running");
    assert.equal(next.buildVersion, "9.9.9");
  });

  it("keeps a silent in-flight execute running past the stale TTL via heartbeat timer", async () => {
    setOperationTimingForTests({ staleMs: 40, heartbeatMs: 15 });
    let release!: () => void;
    setExecuteOperationForTests(() => new Promise<void>((resolve) => { release = resolve; }));
    startOperation("deploy", "staging", undefined, undefined, "1.0.0");
    await delay(90);
    const runs = listOperationRuns();
    assert.equal(runs[0]?.status, "running");
    release();
    await delay(20);
  });

  it("abandons metadata but keeps the lock until execute settles", async () => {
    let release!: () => void;
    setExecuteOperationForTests(() => new Promise<void>((resolve) => { release = resolve; }));
    startOperation("deploy", "staging", undefined, undefined, "1.0.0");
    const abandoned = abandonActiveOperation("staging");
    assert.equal(abandoned.status, "failed");
    assert.match(abandoned.error ?? "", /Abandoned by operator/);
    assert.throws(() => startOperation("prune", "staging"), /still finishing|lock is held/);
    const lockPath = join(process.env.UCT_HOME!, "web-runs", ".active.lock");
    assert.equal(existsSync(lockPath), true);
    release();
    await delay(20);
    const after = listOperationRuns().find((run) => run.id === abandoned.id);
    assert.equal(after?.status, "failed");
    assert.match(after?.error ?? "", /Abandoned by operator/);
    const again = startOperation("prune", "staging");
    assert.equal(again.action, "prune");
  });

  it("rejects abandon without staging confirmation or when nothing is running", () => {
    assert.throws(() => abandonActiveOperation("nope"), /Type staging exactly/);
    assert.throws(() => abandonActiveOperation("staging"), /No running operation/);
  });

  it("rejects invalid log ids and returns full log when requested", async () => {
    assert.throws(() => operationLog("../etc/passwd"), /Invalid run id/);
    let release!: () => void;
    setExecuteOperationForTests(() => new Promise<void>((resolve) => { release = resolve; }));
    const run = startOperation("deploy", "staging", undefined, undefined, "1.0.0");
    const logPath = join(process.env.UCT_HOME!, "web-runs", `${run.id}.log`);
    const lines = Array.from({ length: 520 }, (_, i) => `line-${i}`);
    writeFileSync(logPath, `${lines.join("\n")}\n`, { mode: 0o600 });
    const tailed = operationLog(run.id);
    assert.ok(tailed.includes("line-519"));
    assert.equal(tailed.includes("line-0"), false);
    assert.ok(tailed.split("\n").filter(Boolean).length <= 500);
    assert.equal(operationLog(run.id, { full: true }).split("\n").filter(Boolean).length, 520);
    release();
    await delay(10);
  });

  it("writes an exclusive active lock while running", async () => {
    let release!: () => void;
    setExecuteOperationForTests(() => new Promise<void>((resolve) => { release = resolve; }));
    const run = startOperation("deploy", "staging", undefined, undefined, "1.0.0");
    const lockPath = join(process.env.UCT_HOME!, "web-runs", ".active.lock");
    assert.equal(existsSync(lockPath), true);
    assert.equal(readFileSync(lockPath, "utf8").trim(), run.id);
    release();
    await delay(10);
  });
});

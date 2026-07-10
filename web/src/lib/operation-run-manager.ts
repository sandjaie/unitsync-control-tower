/**
 * File: web/src/lib/operation-run-manager.ts
 * Purpose: Local web-run persistence, single-flight lock, heartbeat stale recovery, and backend handoff.
 * Consumers: web/src/lib/operation-runs.ts, web/src/lib/operation-request.ts, tests/operation-runs.test.ts
 * Feature: UnitSync control tower web operations.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  ControlTowerBackend,
  type ControlTowerAction,
  type ControlTowerBuildOutput,
  type ControlTowerOperation,
  type ControlTowerReview,
} from "../../../dist/backend/src/control-tower.js";
import type { DeployReporter, DeployStage, NoteKind } from "../../../dist/backend/src/reporter.js";

export type OperationAction = ControlTowerAction;
export type OperationSource = NonNullable<ControlTowerOperation["source"]>;
export type OperationStatus = "running" | "succeeded" | "failed";

export interface OperationRun {
  readonly id: string;
  readonly action: OperationAction;
  readonly allowContractMigrations?: boolean;
  readonly environment: "staging";
  readonly status: OperationStatus;
  readonly startedAt: string;
  readonly heartbeatAt?: string;
  readonly finishedAt?: string;
  readonly exitCode?: number;
  readonly error?: string;
  readonly pid: number;
  readonly artifactKey?: string;
  readonly buildVersion?: string;
  readonly source?: OperationSource;
  readonly outputs?: readonly ControlTowerBuildOutput[];
  readonly review?: ControlTowerReview;
}

/** Runs with no heartbeat refresh for this long are treated as abandoned (Next.js PID can outlive work). */
let OPERATION_STALE_MS = 90_000;

/** Independent of reporter I/O so silent Flyway/ECS waits do not look abandoned. */
let OPERATION_HEARTBEAT_MS = 30_000;

type ExecuteFn = (run: OperationRun) => Promise<void>;

let executeImpl: ExecuteFn = defaultExecute;
const inflight = new Set<string>();

export function setExecuteOperationForTests(fn: ExecuteFn | null): void {
  executeImpl = fn ?? defaultExecute;
}

export function setOperationTimingForTests(timing: { staleMs?: number; heartbeatMs?: number } | null): void {
  OPERATION_STALE_MS = timing?.staleMs ?? 90_000;
  OPERATION_HEARTBEAT_MS = timing?.heartbeatMs ?? 30_000;
}

function runsDir(): string {
  return join(process.env.UCT_HOME ?? join(homedir(), ".uct"), "web-runs");
}

function lockPath(): string {
  return join(runsDir(), ".active.lock");
}

export function startOperation(
  action: OperationAction,
  confirmation: string,
  artifactKey?: string,
  source?: OperationSource,
  buildVersion?: string,
  allowContractMigrations = false,
): OperationRun {
  if (confirmation !== "staging") throw new Error("Type staging exactly to confirm this operation.");
  reconcileAll();
  const active = listOperationRuns().find((run) => run.status === "running");
  if (active) throw new Error(`${active.action} run ${active.id} is already in progress.`);
  if (existsSync(lockPath())) {
    const holder = readFileSync(lockPath(), "utf8").trim();
    if (inflight.has(holder)) {
      throw new Error(`Operation ${holder} is still finishing; wait before starting another.`);
    }
  }

  mkdirSync(runsDir(), { recursive: true, mode: 0o700 });
  const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const run: OperationRun = {
    id,
    action,
    environment: "staging",
    status: "running",
    startedAt: now,
    heartbeatAt: now,
    pid: process.pid,
    ...(allowContractMigrations ? { allowContractMigrations: true } : {}),
    ...(artifactKey ? { artifactKey } : {}),
    ...(source ? { source } : {}),
    ...(buildVersion ? { buildVersion } : {}),
  };
  acquireActiveLock(id);
  writeRun(run);
  inflight.add(id);
  void runWithHeartbeat(run, executeImpl).finally(() => {
    inflight.delete(id);
    releaseActiveLock(id);
  });
  return run;
}

export function abandonActiveOperation(confirmation: string): OperationRun {
  if (confirmation !== "staging") throw new Error("Type staging exactly to confirm this operation.");
  reconcileAll();
  const active = listOperationRuns().find((run) => run.status === "running");
  if (!active) throw new Error("No running operation to abandon.");
  return markFailed(active, "Abandoned by operator. In-flight AWS work may still be running until the local execute finishes.");
}

export function listOperationRuns(limit = 20): OperationRun[] {
  reconcileAll();
  if (!existsSync(runsDir())) return [];
  return readdirSync(runsDir())
    .filter((name) => name.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, limit)
    .flatMap((name) => {
      try {
        return [JSON.parse(readFileSync(join(runsDir(), name), "utf8")) as OperationRun];
      } catch {
        return [];
      }
    });
}

export function getOperationRun(id: string): OperationRun | null {
  if (!/^\d+-[a-f0-9]{8}$/.test(id)) throw new Error("Invalid run id.");
  const path = join(runsDir(), `${id}.json`);
  if (!existsSync(path)) return null;
  return reconcileInterruptedRun(JSON.parse(readFileSync(path, "utf8")) as OperationRun);
}

export function operationLog(id: string, options?: { full?: boolean }): string {
  if (!/^\d+-[a-f0-9]{8}$/.test(id)) throw new Error("Invalid run id.");
  const path = join(runsDir(), `${id}.log`);
  if (!existsSync(path)) return "";
  const lines = readFileSync(path, "utf8").split("\n");
  if (options?.full) return lines.join("\n");
  return lines.slice(-500).join("\n");
}

function reconcileAll(): void {
  if (!existsSync(runsDir())) return;
  for (const name of readdirSync(runsDir())) {
    if (!name.endsWith(".json")) continue;
    try {
      reconcileInterruptedRun(JSON.parse(readFileSync(join(runsDir(), name), "utf8")) as OperationRun);
    } catch {
      // ignore corrupt run files
    }
  }
  if (!existsSync(lockPath())) return;
  const holder = readFileSync(lockPath(), "utf8").trim();
  const active = readdirSync(runsDir())
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try {
        return [JSON.parse(readFileSync(join(runsDir(), name), "utf8")) as OperationRun];
      } catch {
        return [];
      }
    })
    .find((run) => run.status === "running" || inflight.has(run.id));
  if (active || inflight.has(holder)) return;
  const holderPath = join(runsDir(), `${holder}.json`);
  if (!existsSync(holderPath)) {
    releaseActiveLock();
    return;
  }
  try {
    const holderRun = JSON.parse(readFileSync(holderPath, "utf8")) as OperationRun;
    if (!processIsAlive(holderRun.pid)) releaseActiveLock();
  } catch {
    releaseActiveLock();
  }
}

function reconcileInterruptedRun(run: OperationRun): OperationRun {
  if (run.status !== "running") return run;
  if (inflight.has(run.id)) return run;
  const dead = !processIsAlive(run.pid);
  const stale = isHeartbeatStale(run);
  if (!dead && !stale) return run;

  const reason = dead
    ? "Local Control Tower process exited before completion."
    : "Operation heartbeat went stale; the local console likely abandoned in-flight work.";
  return markFailed(run, reason);
}

function isHeartbeatStale(run: OperationRun): boolean {
  const beat = Date.parse(run.heartbeatAt ?? run.startedAt);
  return Number.isFinite(beat) && Date.now() - beat > OPERATION_STALE_MS;
}

function markFailed(run: OperationRun, error: string): OperationRun {
  const failed: OperationRun = {
    ...run,
    status: "failed",
    finishedAt: new Date().toISOString(),
    exitCode: 1,
    error,
  };
  appendFileSync(
    join(runsDir(), `${run.id}.log`),
    `${new Date().toISOString()}  [operation] FAILED: ${error}\n`,
    { mode: 0o600 },
  );
  writeRun(failed);
  // Keep the lock while any live process may still be executing this run.
  // Only clear orphaned locks after the owner pid is gone (crash / restart).
  if (!inflight.has(run.id) && !processIsAlive(run.pid)) releaseActiveLock(run.id);
  return failed;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function acquireActiveLock(id: string): void {
  mkdirSync(runsDir(), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(lockPath(), `${id}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const holder = existsSync(lockPath()) ? readFileSync(lockPath(), "utf8").trim() : "unknown";
    throw new Error(`Another operation lock is held (${holder}).`);
  }
}

function releaseActiveLock(id?: string): void {
  if (!existsSync(lockPath())) return;
  if (id !== undefined) {
    const holder = readFileSync(lockPath(), "utf8").trim();
    if (holder !== id) return;
  }
  unlinkSync(lockPath());
}

function touchHeartbeat(run: OperationRun): void {
  const path = join(runsDir(), `${run.id}.json`);
  if (!existsSync(path)) return;
  const current = JSON.parse(readFileSync(path, "utf8")) as OperationRun;
  if (current.status !== "running") return;
  writeRun({ ...current, heartbeatAt: new Date().toISOString() });
}

async function runWithHeartbeat(run: OperationRun, execute: ExecuteFn): Promise<void> {
  const timer = setInterval(() => touchHeartbeat(run), OPERATION_HEARTBEAT_MS);
  // Do not keep the process alive solely for heartbeats (tests + idle console).
  timer.unref();
  touchHeartbeat(run);
  try {
    await execute(run);
  } finally {
    clearInterval(timer);
  }
}

async function defaultExecute(run: OperationRun): Promise<void> {
  const logPath = join(runsDir(), `${run.id}.log`);
  const reporter = fileReporter(logPath, run);
  try {
    const result = await new ControlTowerBackend(run.environment).run(
      {
        action: run.action,
        ...(run.allowContractMigrations ? { allowContractMigrations: true } : {}),
        ...(run.artifactKey ? { artifactKey: run.artifactKey } : {}),
        ...(run.source ? { source: run.source } : {}),
        ...(run.buildVersion ? { buildVersion: run.buildVersion } : {}),
      },
      reporter,
    );
    if (!stillRunning(run.id)) return;
    appendFileSync(logPath, `\n${result.detail}\n`, { mode: 0o600 });
    writeRun({
      ...run,
      status: result.ok ? "succeeded" : "failed",
      finishedAt: new Date().toISOString(),
      exitCode: result.ok ? 0 : 1,
      ...(result.ok ? {} : { error: result.detail }),
      ...(result.outputs?.length ? { outputs: result.outputs } : {}),
      ...(result.review ? { review: result.review } : {}),
    });
  } catch (error) {
    if (!stillRunning(run.id)) return;
    const message = error instanceof Error ? error.message : String(error);
    const diagnostic = error instanceof Error ? error.stack ?? message : message;
    appendFileSync(logPath, `\n${diagnostic}\n`, { mode: 0o600 });
    writeRun({ ...run, status: "failed", finishedAt: new Date().toISOString(), exitCode: 1, error: message });
  }
}

function stillRunning(id: string): boolean {
  const path = join(runsDir(), `${id}.json`);
  if (!existsSync(path)) return false;
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as OperationRun).status === "running";
  } catch {
    return false;
  }
}

function fileReporter(path: string, run: OperationRun): DeployReporter {
  const write = (line: string) => {
    appendFileSync(path, `${new Date().toISOString()}  ${line}\n`, { mode: 0o600 });
    touchHeartbeat(run);
  };
  return {
    stageStart: (stage, label) => write(`[${stage}] ${label}`),
    stageProgress: (stage, detail) => write(`[${stage}] ${detail}`),
    stageDetail: (stage, lines) => lines.forEach((line) => write(`[${stage}] ${line}`)),
    stageDone: (stage, summary) => write(`[${stage}] ${summary || "done"}`),
    stageFailed: (stage, message) => write(`[${stage}] FAILED: ${message}`),
    note: (kind: NoteKind, lines) => lines.forEach((line) => write(`[${kind}] ${line}`)),
    stageLog: (stage: DeployStage, line) => write(`[${stage}] ${line}`),
  };
}

function writeRun(run: OperationRun): void {
  mkdirSync(runsDir(), { recursive: true, mode: 0o700 });
  writeFileSync(join(runsDir(), `${run.id}.json`), `${JSON.stringify(run, null, 2)}\n`, { mode: 0o600 });
}

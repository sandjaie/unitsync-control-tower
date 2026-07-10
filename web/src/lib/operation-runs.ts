import "server-only";

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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

const runsDir = join(process.env.UCT_HOME ?? join(homedir(), ".uct"), "web-runs");

export function startOperation(
  action: OperationAction,
  confirmation: string,
  artifactKey?: string,
  source?: OperationSource,
  buildVersion?: string,
  allowContractMigrations = false,
): OperationRun {
  if (confirmation !== "staging") throw new Error("Type staging exactly to confirm this operation.");
  const active = listOperationRuns().find((run) => run.status === "running");
  if (active) throw new Error(`${active.action} run ${active.id} is already in progress.`);

  mkdirSync(runsDir, { recursive: true, mode: 0o700 });
  const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const run: OperationRun = {
    id,
    action,
    environment: "staging",
    status: "running",
    startedAt: new Date().toISOString(),
    pid: process.pid,
    ...(allowContractMigrations ? { allowContractMigrations: true } : {}),
    ...(artifactKey ? { artifactKey } : {}),
    ...(source ? { source } : {}),
    ...(buildVersion ? { buildVersion } : {}),
  };
  writeRun(run);
  void execute(run);
  return run;
}

export function listOperationRuns(limit = 20): OperationRun[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, limit)
    .flatMap((name) => {
      try {
        return [reconcileInterruptedRun(JSON.parse(readFileSync(join(runsDir, name), "utf8")) as OperationRun)];
      } catch {
        return [];
      }
    });
}

function reconcileInterruptedRun(run: OperationRun): OperationRun {
  if (run.status !== "running" || processIsAlive(run.pid)) return run;

  const interrupted: OperationRun = {
    ...run,
    status: "failed",
    finishedAt: new Date().toISOString(),
    exitCode: 1,
    error: "Local Control Tower process exited before completion.",
  };
  appendFileSync(
    join(runsDir, `${run.id}.log`),
    `${new Date().toISOString()}  [operation] FAILED: local control-tower process exited before completion\n`,
    { mode: 0o600 },
  );
  writeRun(interrupted);
  return interrupted;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function operationLog(id: string): string {
  if (!/^\d+-[a-f0-9]{8}$/.test(id)) throw new Error("Invalid run id.");
  const path = join(runsDir, `${id}.log`);
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8").split("\n").slice(-500).join("\n");
}

async function execute(run: OperationRun): Promise<void> {
  const logPath = join(runsDir, `${run.id}.log`);
  const reporter = fileReporter(logPath);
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
    const message = error instanceof Error ? error.message : String(error);
    const diagnostic = error instanceof Error ? error.stack ?? message : message;
    appendFileSync(logPath, `\n${diagnostic}\n`, { mode: 0o600 });
    writeRun({ ...run, status: "failed", finishedAt: new Date().toISOString(), exitCode: 1, error: message });
  }
}

function fileReporter(path: string): DeployReporter {
  const write = (line: string) => appendFileSync(path, `${new Date().toISOString()}  ${line}\n`, { mode: 0o600 });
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
  mkdirSync(runsDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(runsDir, `${run.id}.json`), `${JSON.stringify(run, null, 2)}\n`, { mode: 0o600 });
}

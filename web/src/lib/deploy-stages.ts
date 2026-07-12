/**
 * File: web/src/lib/deploy-stages.ts
 * Purpose: Infer deployment flight-path stage status from reporter log lines.
 * Consumers: web/src/components/deploy/operation-stage-list.tsx, web/src/components/deploy-operation-dialog.tsx, web/src/lib/deploy-operation-dialog-state.ts, tests/deploy-stages.test.ts
 * Feature: UnitSync control tower web operations.
 */

import { stageLabel } from "./stage-labels";

export type DeploymentAction = "deploy" | "migrate" | "rollback" | "prune" | "deploy-cac" | "deploy-platform";
export type DeploymentStageStatus = "pending" | "running" | "succeeded" | "failed";

export interface DeploymentStage {
  readonly id: string;
  readonly label: string;
  readonly status: DeploymentStageStatus;
}

const STAGE_IDS: Record<DeploymentAction, readonly string[]> = {
  deploy: [
    "migration-plan",
    "migration-safety",
    "secret-preflight",
    "migrate",
    "register",
    "roll",
    "verify",
    "smoke",
    "prune",
  ],
  migrate: ["migration-plan", "migration-safety", "migrate", "prune"],
  "deploy-cac": ["preflight", "download", "sync", "invalidate"],
  "deploy-platform": ["preflight", "download", "sync", "invalidate"],
  rollback: ["roll"],
  prune: ["prune"],
};

export function isDeploymentAction(action: string): action is DeploymentAction {
  return action in STAGE_IDS;
}

export function deploymentStages(
  action: DeploymentAction,
  log: string,
  runStatus: "running" | "succeeded" | "failed",
): DeploymentStage[] {
  const ids = STAGE_IDS[action];
  const seen = ids.map((id) => log.includes(`[${id}]`));
  const current = seen.lastIndexOf(true);

  return ids.map((id, index) => {
    const label = stageLabel(id);
    let status: DeploymentStageStatus = "pending";
    if (current >= 0 && index < current) status = "succeeded";
    if (index === current) {
      status = runStatus === "running" ? "running" : runStatus;
      if (log.includes(`[${id}] FAILED:`)) status = "failed";
    }
    if (runStatus === "succeeded" && current >= 0 && index <= current) status = "succeeded";
    return { id, label, status };
  });
}

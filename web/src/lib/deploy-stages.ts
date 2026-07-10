export type DeploymentAction = "deploy" | "migrate" | "rollback" | "prune" | "deploy-cac" | "deploy-platform";
export type DeploymentStageStatus = "pending" | "running" | "succeeded" | "failed";

export interface DeploymentStage {
  readonly id: string;
  readonly label: string;
  readonly status: DeploymentStageStatus;
}

const STAGES: Record<DeploymentAction, ReadonlyArray<readonly [string, string]>> = {
  deploy: [
    ["migration-plan", "Check database state"],
    ["migration-safety", "Review migrations"],
    ["secret-preflight", "Verify secrets"],
    ["migrate", "Run Flyway"],
    ["register", "Register backend"],
    ["roll", "Roll ECS service"],
    ["verify", "Verify revision"],
    ["smoke", "Run smoke checks"],
    ["prune", "Prune revisions"],
  ],
  migrate: [
    ["migration-plan", "Check database state"],
    ["migration-safety", "Review migrations"],
    ["migrate", "Run Flyway"],
    ["prune", "Prune revisions"],
  ],
  "deploy-cac": [["build", "Prepare artifact"], ["sync", "Publish files"], ["invalidate", "Refresh CDN"]],
  "deploy-platform": [["build", "Prepare artifact"], ["sync", "Publish files"], ["invalidate", "Refresh CDN"]],
  rollback: [["roll", "Roll back service"]],
  prune: [["prune", "Prune revisions"]],
};

export function isDeploymentAction(action: string): action is DeploymentAction {
  return action in STAGES;
}

export function deploymentStages(
  action: DeploymentAction,
  log: string,
  runStatus: "running" | "succeeded" | "failed",
): DeploymentStage[] {
  const stages = STAGES[action];
  const seen = stages.map(([id]) => log.includes(`[${id}]`));
  const current = seen.lastIndexOf(true);

  return stages.map(([id, label], index) => {
    let status: DeploymentStageStatus = "pending";
    if (seen[index] && index < current) status = "succeeded";
    if (index === current) {
      status = runStatus === "running" ? "running" : runStatus;
      if (log.includes(`[${id}] FAILED:`)) status = "failed";
    }
    if (runStatus === "succeeded" && seen[index]) status = "succeeded";
    return { id, label, status };
  });
}

/**
 * File: web/src/lib/deploy-operation-dialog-state.ts
 * Purpose: Pure helpers for the deploy operation dialog: deployment run
 *   selection, progress calculation, action labels, and review-state checks.
 * Consumers: web/src/components/deploy-operation-dialog.tsx
 * Feature: UnitSync control tower web operations.
 */

import { isDeploymentAction, type DeploymentStage } from "@/lib/deploy-stages";

type OperationRunLike = {
  readonly action: string;
  readonly error?: string | null;
  readonly review?: { readonly kind: string } | null;
};

export function deploymentRunsFor<Run extends OperationRunLike>(runs: readonly Run[]): Run[] {
  return runs.filter((run) => isDeploymentAction(run.action));
}

export function selectedDeploymentRun<Run extends OperationRunLike>({
  deploymentRuns,
  selected,
}: {
  readonly deploymentRuns: readonly Run[];
  readonly selected: Run | null;
}): Run | null {
  return selected && isDeploymentAction(selected.action) ? selected : deploymentRuns[0] ?? null;
}

export function progressForStages(stages: readonly DeploymentStage[]): number {
  if (!stages.length) return 0;
  const completed = stages.filter((stage) => stage.status === "succeeded").length;
  const runningCredit = stages.some((stage) => stage.status === "running") ? 0.5 : 0;
  return Math.round(((completed + runningCredit) / stages.length) * 100);
}

export function reviewRequired(run: OperationRunLike | null): boolean {
  return run?.review?.kind === "contract-migrations";
}

export function legacyReviewRequired(run: OperationRunLike | null, hasStructuredReview: boolean): boolean {
  return !hasStructuredReview && Boolean(run?.error?.includes("contract-migration finding(s)"));
}

export function actionLabel(action: string): string {
  switch (action) {
    case "deploy": return "Backend release";
    case "migrate": return "Flyway migration";
    case "deploy-cac": return "Community Admin";
    case "deploy-platform": return "Platform Admin";
    case "rollback": return "Service rollback";
    case "prune": return "Revision pruning";
    default: return action.replaceAll("-", " ");
  }
}

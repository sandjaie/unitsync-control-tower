/**
 * File: web/src/components/deploy/operation-run-panel.tsx
 * Purpose: Active deployment run details for the operation dialog: stage list,
 *   review/failure callouts, and live log output.
 * Consumers: web/src/components/deploy-operation-dialog.tsx
 * Feature: UnitSync control tower web operations.
 */

import { ContractMigrationReview } from "@/components/deploy/contract-migration-review";
import { OperationFailureAlert } from "@/components/deploy/operation-failure-alert";
import { OperationStageList } from "@/components/deploy/operation-stage-list";
import type { DeploymentStage } from "@/lib/deploy-stages";

type DialogRun = {
  readonly buildVersion?: string | null;
  readonly error?: string | null;
  readonly review?: { readonly findingCount?: number };
  readonly status: string;
};

export function OperationRunPanel({
  approving,
  legacyReview,
  log,
  onApprove,
  reviewRequired,
  reviewText,
  run,
  setReviewText,
  stages,
}: {
  readonly approving: boolean;
  readonly legacyReview: boolean;
  readonly log: string;
  readonly onApprove: () => void;
  readonly reviewRequired: boolean;
  readonly reviewText: string;
  readonly run: DialogRun;
  readonly setReviewText: (value: string) => void;
  readonly stages: DeploymentStage[];
}) {
  return (
    <div className="grid min-h-0 md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="border-b border-border/70 bg-muted/20 p-4 md:border-r md:border-b-0">
        <OperationStageList stages={stages} />
      </aside>

      <div className="flex min-h-0 flex-col gap-4 p-4">
        <OperationFailureAlert
          error={run.error}
          legacyReview={legacyReview}
          reviewRequired={reviewRequired}
          status={run.status}
        />

        {reviewRequired ? (
          <ContractMigrationReview
            approving={approving}
            buildVersion={run.buildVersion}
            findingCount={run.review?.findingCount}
            onApprove={onApprove}
            reviewText={reviewText}
            setReviewText={setReviewText}
          />
        ) : null}

        <div className="min-h-0 flex-1">
          <p className="mb-2 text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">Live output</p>
          <pre className="h-[min(44vh,26rem)] overflow-auto rounded-lg border border-border/70 bg-black/55 p-4 font-mono text-xs leading-relaxed text-zinc-300">
            {log || "Waiting for deployment output…"}
          </pre>
        </div>
      </div>
    </div>
  );
}

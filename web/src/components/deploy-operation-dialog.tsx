"use client";

import { useState } from "react";
import { History } from "lucide-react";

import { OperationAbandonControl } from "@/components/deploy/operation-abandon-control";
import { OperationRunPanel } from "@/components/deploy/operation-run-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { deploymentStages, isDeploymentAction } from "@/lib/deploy-stages";
import {
  actionLabel,
  deploymentRunsFor,
  legacyReviewRequired,
  progressForStages,
  reviewRequired as needsReview,
  selectedDeploymentRun,
} from "@/lib/deploy-operation-dialog-state";
import type { OperationRun } from "@/lib/operation-runs";

export function DeployOperationDialog({
  runs,
  selected,
  log,
  open,
  onOpenChange,
  onSelect,
  onApproveContractMigrations,
  onAbandon,
  abandoning,
}: {
  runs: OperationRun[];
  selected: OperationRun | null;
  log: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (run: OperationRun) => void;
  onApproveContractMigrations: (run: OperationRun) => Promise<void>;
  onAbandon?: (confirmation: string) => Promise<void>;
  abandoning?: boolean;
}) {
  const [reviewText, setReviewText] = useState("");
  const [abandonText, setAbandonText] = useState("");
  const [approving, setApproving] = useState(false);
  const deploymentRuns = deploymentRunsFor(runs);
  const run = selectedDeploymentRun({ deploymentRuns, selected });

  const stages = run && isDeploymentAction(run.action) ? deploymentStages(run.action, log, run.status) : [];
  const progress = progressForStages(stages);
  const reviewRequired = needsReview(run);
  const legacyReview = legacyReviewRequired(run, reviewRequired);

  async function approveContractMigrations() {
    if (!run || reviewText !== "reviewed") return;
    setApproving(true);
    try {
      await onApproveContractMigrations(run);
    } finally {
      setApproving(false);
    }
  }

  function showLatest() {
    const latest = deploymentRuns[0];
    if (!latest) return;
    onSelect(latest);
    setReviewText("");
    onOpenChange(true);
  }

  function changeOpen(next: boolean) {
    if (!next) {
      setReviewText("");
      setAbandonText("");
    }
    onOpenChange(next);
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={!deploymentRuns.length} onClick={showLatest}>
        <History data-icon="inline-start" />
        Deployment activity
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-hidden p-0 sm:max-w-5xl" showCloseButton={run?.status !== "running"}>
          <DialogHeader className="border-b border-border/70 px-5 py-4 pr-12">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <DialogTitle className="text-lg">Deployment flight path</DialogTitle>
                <DialogDescription className="mt-1 truncate font-mono text-xs">
                  {run ? `${actionLabel(run.action)} · ${run.buildVersion ?? run.artifactKey ?? run.id}` : "No deployment selected"}
                </DialogDescription>
              </div>
              {run ? <RunBadge status={run.status} /> : null}
            </div>
            <Progress value={progress} aria-label={`Deployment ${progress}% complete`} />
          </DialogHeader>

          {run ? (
            <OperationRunPanel
              approving={approving}
              legacyReview={legacyReview}
              log={log}
              onApprove={() => void approveContractMigrations()}
              reviewRequired={reviewRequired}
              reviewText={reviewText}
              run={run}
              setReviewText={setReviewText}
              stages={stages}
            />
          ) : (
            <p className="p-8 text-center text-sm text-muted-foreground">No deployment runs yet.</p>
          )}

          <DialogFooter className="mx-0 mb-0 px-4 py-3" showCloseButton>
            <OperationAbandonControl
              abandonText={abandonText}
              abandoning={abandoning}
              onAbandon={onAbandon}
              running={run?.status === "running"}
              setAbandonText={setAbandonText}
            />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RunBadge({ status }: { status: OperationRun["status"] }) {
  return <Badge variant={status === "failed" ? "destructive" : status === "running" ? "secondary" : "default"}>{status}</Badge>;
}

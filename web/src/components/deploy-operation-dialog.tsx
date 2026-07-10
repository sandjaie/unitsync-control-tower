"use client";

import { useState } from "react";
import { CheckCircle2, Circle, History, LoaderCircle, ShieldAlert, XCircle } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import type { OperationRun } from "@/lib/operation-runs";
import { deploymentStages, isDeploymentAction, type DeploymentStageStatus } from "@/lib/deploy-stages";
import { cn } from "@/lib/utils";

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
  const deploymentRuns = runs.filter((run) => isDeploymentAction(run.action));
  const run = selected && isDeploymentAction(selected.action) ? selected : deploymentRuns[0] ?? null;

  const stages = run && isDeploymentAction(run.action) ? deploymentStages(run.action, log, run.status) : [];
  const progress = stages.length
    ? Math.round((stages.filter((stage) => stage.status === "succeeded").length + (stages.some((stage) => stage.status === "running") ? 0.5 : 0)) / stages.length * 100)
    : 0;
  const reviewRequired = run?.review?.kind === "contract-migrations";
  const legacyReview = !reviewRequired && Boolean(run?.error?.includes("contract-migration finding(s)"));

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
            <div className="grid min-h-0 md:grid-cols-[15rem_minmax(0,1fr)]">
              <aside className="border-b border-border/70 bg-muted/20 p-4 md:border-r md:border-b-0">
                <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-1">
                  {stages.map((stage, index) => (
                    <li key={stage.id} className="relative flex items-start gap-3 rounded-lg px-2 py-2">
                      <StageIcon status={stage.status} />
                      <div className="min-w-0">
                        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground">Stage {index + 1}</p>
                        <p className={cn("text-sm", stage.status === "running" && "font-medium text-primary")}>{stage.label}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </aside>

              <div className="flex min-h-0 flex-col gap-4 p-4">
                {run.status === "failed" && run.error ? (
                  <Alert variant="destructive">
                    <XCircle />
                    <AlertTitle>{reviewRequired || legacyReview ? "Migration review required" : "Deployment failed"}</AlertTitle>
                    <AlertDescription>
                      {legacyReview
                        ? "This earlier run predates in-console review. Launch the selected release again to capture the complete findings and continue here."
                        : run.error}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {reviewRequired ? (
                  <div className="flex flex-col gap-3 rounded-lg border border-destructive/35 bg-destructive/5 p-3">
                    <div className="flex items-start gap-2">
                      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
                      <div>
                        <p className="text-sm font-medium">Review all {run.review?.findingCount} findings in the output below</p>
                        <p className="text-xs text-muted-foreground">Database changes are forward-only. Confirm only when the previous backend remains compatible with this schema.</p>
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                      <Input
                        aria-label="Contract migration review confirmation"
                        value={reviewText}
                        onChange={(event) => setReviewText(event.target.value)}
                        placeholder="Type reviewed"
                        autoComplete="off"
                      />
                      <Button
                        type="button"
                        variant="destructive"
                        disabled={reviewText !== "reviewed" || approving || !run.buildVersion}
                        onClick={() => void approveContractMigrations()}
                      >
                        {approving ? "Starting…" : "Deploy after review"}
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="min-h-0 flex-1">
                  <p className="mb-2 text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">Live output</p>
                  <pre className="h-[min(44vh,26rem)] overflow-auto rounded-lg border border-border/70 bg-black/55 p-4 font-mono text-xs leading-relaxed text-zinc-300">
                    {log || "Waiting for deployment output…"}
                  </pre>
                </div>
              </div>
            </div>
          ) : (
            <p className="p-8 text-center text-sm text-muted-foreground">No deployment runs yet.</p>
          )}

          <DialogFooter className="mx-0 mb-0 px-4 py-3" showCloseButton>
            {run?.status === "running" ? (
              <div className="mr-auto flex w-full max-w-xl flex-col gap-2">
                <p className="text-xs text-muted-foreground">
                  This operation continues if you close this window. Mark failed only stops tracking here; AWS work may keep running until the local execute finishes.
                </p>
                {onAbandon ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label="Abandon confirmation"
                      className="max-w-[12rem]"
                      value={abandonText}
                      onChange={(event) => setAbandonText(event.target.value)}
                      placeholder="Type staging"
                      autoComplete="off"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={abandoning || abandonText !== "staging"}
                      onClick={() => void onAbandon(abandonText)}
                    >
                      {abandoning ? "Marking failed…" : "Mark failed"}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function StageIcon({ status }: { status: DeploymentStageStatus }) {
  if (status === "succeeded") return <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />;
  if (status === "failed") return <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" />;
  if (status === "running") return <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-primary" />;
  return <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground/45" />;
}

function RunBadge({ status }: { status: OperationRun["status"] }) {
  return <Badge variant={status === "failed" ? "destructive" : status === "running" ? "secondary" : "default"}>{status}</Badge>;
}

function actionLabel(action: OperationRun["action"]) {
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

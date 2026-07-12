/**
 * File: web/src/components/deploy/contract-migration-review.tsx
 * Purpose: Contract-migration review and approval controls for the deployment
 *   operation dialog.
 * Consumers: web/src/components/deploy-operation-dialog.tsx
 * Feature: UnitSync control tower web operations.
 */

import { ShieldAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function ContractMigrationReview({
  approving,
  buildVersion,
  findingCount,
  onApprove,
  reviewText,
  setReviewText,
}: {
  readonly approving: boolean;
  readonly buildVersion: string | null | undefined;
  readonly findingCount: number | undefined;
  readonly onApprove: () => void;
  readonly reviewText: string;
  readonly setReviewText: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-destructive/35 bg-destructive/5 p-3">
      <div className="flex items-start gap-2">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div>
          <p className="text-sm font-medium">Review all {findingCount} findings in the output below</p>
          <p className="text-xs text-muted-foreground">
            Database changes are forward-only. Confirm only when the previous backend remains compatible with this schema.
          </p>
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
          disabled={reviewText !== "reviewed" || approving || !buildVersion}
          onClick={onApprove}
        >
          {approving ? "Starting…" : "Deploy after review"}
        </Button>
      </div>
    </div>
  );
}

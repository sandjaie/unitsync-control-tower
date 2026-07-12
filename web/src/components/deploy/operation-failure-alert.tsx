/**
 * File: web/src/components/deploy/operation-failure-alert.tsx
 * Purpose: Failure and migration-review alert copy for the deployment operation
 *   dialog.
 * Consumers: web/src/components/deploy-operation-dialog.tsx
 * Feature: UnitSync control tower web operations.
 */

import { XCircle } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function OperationFailureAlert({
  error,
  legacyReview,
  reviewRequired,
  status,
}: {
  readonly error: string | null | undefined;
  readonly legacyReview: boolean;
  readonly reviewRequired: boolean;
  readonly status: string;
}) {
  if (status !== "failed" || !error) return null;

  return (
    <Alert variant="destructive">
      <XCircle />
      <AlertTitle>{reviewRequired || legacyReview ? "Migration review required" : "Deployment failed"}</AlertTitle>
      <AlertDescription>
        {legacyReview
          ? "This earlier run predates in-console review. Launch the selected release again to capture the complete findings and continue here."
          : error}
      </AlertDescription>
    </Alert>
  );
}

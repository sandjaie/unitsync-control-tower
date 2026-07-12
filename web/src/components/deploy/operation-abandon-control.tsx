/**
 * File: web/src/components/deploy/operation-abandon-control.tsx
 * Purpose: Mark-failed controls for a running deployment operation dialog.
 * Consumers: web/src/components/deploy-operation-dialog.tsx
 * Feature: UnitSync control tower web operations.
 */

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function OperationAbandonControl({
  abandonText,
  abandoning,
  onAbandon,
  running,
  setAbandonText,
}: {
  readonly abandonText: string;
  readonly abandoning: boolean | undefined;
  readonly onAbandon: ((confirmation: string) => Promise<void>) | undefined;
  readonly running: boolean;
  readonly setAbandonText: (value: string) => void;
}) {
  if (!running) return null;

  return (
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
  );
}

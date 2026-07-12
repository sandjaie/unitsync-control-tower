/**
 * File: web/src/app/api/operations/[id]/route.ts
 * Purpose: Return one operation run log; full log for contract-migration review.
 * Consumers: web/src/hooks/use-operations.ts
 * Feature: UnitSync control tower web operations.
 */

import { getOperationRun, operationLog } from "@/lib/operation-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const run = getOperationRun(id);
    const full = run?.review?.kind === "contract-migrations";
    return Response.json({ log: operationLog(id, { full }) });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

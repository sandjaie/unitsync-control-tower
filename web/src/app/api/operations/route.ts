/**
 * File: web/src/app/api/operations/route.ts
 * Purpose: Same-origin list/start/abandon API for local Control Tower operations.
 * Consumers: web/src/hooks/use-operations.ts
 * Feature: UnitSync control tower web operations.
 */

import {
  abandonActiveOperation,
  listOperationRuns,
  startOperation,
} from "@/lib/operation-runs";
import { parseOperationPostBody, sameOrigin } from "@/lib/operation-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ runs: listOperationRuns() });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = parseOperationPostBody(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: parsed.status });

  try {
    if (parsed.value.kind === "abandon") {
      return Response.json({ run: abandonActiveOperation(parsed.value.confirmation) });
    }
    return Response.json(
      {
        run: startOperation(
          parsed.value.action,
          parsed.value.confirmation,
          parsed.value.artifactKey,
          parsed.value.source,
          parsed.value.buildVersion,
          parsed.value.allowContractMigrations,
        ),
      },
      { status: 202 },
    );
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}

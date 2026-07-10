import {
  listOperationRuns,
  startOperation,
  type OperationAction,
  type OperationSource,
} from "@/lib/operation-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ runs: listOperationRuns() });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });

  let body: { action?: string; allowContractMigrations?: unknown; confirmation?: string; artifactKey?: string; buildVersion?: unknown; source?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!isAction(body.action)) return Response.json({ error: "Unsupported operation." }, { status: 400 });
  if (body.source !== undefined && !isSource(body.source)) {
    return Response.json({ error: "Unsupported UnitSync source ref." }, { status: 400 });
  }
  if (body.buildVersion !== undefined && !isBuildVersion(body.buildVersion)) {
    return Response.json({ error: "Unsupported published build version." }, { status: 400 });
  }
  if (body.allowContractMigrations !== undefined && typeof body.allowContractMigrations !== "boolean") {
    return Response.json({ error: "Invalid contract-migration review flag." }, { status: 400 });
  }
  if (body.allowContractMigrations && body.action !== "deploy" && body.action !== "migrate") {
    return Response.json({ error: "Contract-migration review applies only to backend deploy or migrate." }, { status: 400 });
  }

  try {
    return Response.json(
      {
        run: startOperation(
          body.action,
          body.confirmation ?? "",
          body.artifactKey,
          body.source,
          body.buildVersion,
          body.allowContractMigrations ?? false,
        ),
      },
      { status: 202 },
    );
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}

function isBuildVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

function isSource(value: unknown): value is OperationSource {
  if (!value || typeof value !== "object") return false;
  const source = value as { kind?: unknown; name?: unknown; tag?: unknown; sha?: unknown; value?: unknown };
  if (source.kind === "develop") return true;
  if (source.kind === "develop-commit") return typeof source.sha === "string" && /^[0-9a-f]{7,40}$/i.test(source.sha);
  if (source.kind === "branch") return typeof source.name === "string" && source.name.length > 0 && source.name.length <= 256;
  if (source.kind === "release") return typeof source.tag === "string" && /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(source.tag);
  return source.kind === "custom" && typeof source.value === "string" && source.value.length > 0 && source.value.length <= 256;
}

function isAction(value: string | undefined): value is OperationAction {
  return value === "build" || value === "deploy" || value === "migrate" || value === "rollback" || value === "prune" ||
    value === "build-cac" || value === "build-platform" || value === "deploy-cac" || value === "deploy-platform";
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

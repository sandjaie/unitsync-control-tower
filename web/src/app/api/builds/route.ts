import { loadPublishedBuildVersions } from "@/lib/control-tower";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const result = await loadPublishedBuildVersions();
  return Response.json(result, {
    status: result.error ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}

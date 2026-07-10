import { fetchGitHubRefCatalog } from "../../../../../dist/backend/src/build/source-ref.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Live UnitSync branch/tag catalog. Credentials stay on the local server. */
export async function GET() {
  try {
    return Response.json(await fetchGitHubRefCatalog(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

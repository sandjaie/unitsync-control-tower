/**
 * File: web/src/app/api/deploy-catalog/route.ts
 * Purpose: Same-origin JSON catalog of published ECR builds and S3 frontend artifacts.
 * Consumers: web/src/components/deploy-launcher.tsx
 * Feature: UnitSync control tower deploy catalog lazy load.
 */

import { loadFrontendArtifacts, loadPublishedBuildVersions } from "@/lib/control-tower";
import { isLoopbackHost } from "@/lib/operation-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Live ECR + S3 deploy catalogs. Credentials stay on the local server. */
export async function GET(request: Request) {
  if (!isLoopbackHost(request.headers.get("host"))) {
    return Response.json({ error: "Requests must target the local console." }, { status: 403 });
  }
  try {
    const [frontendArtifacts, publishedBuilds] = await Promise.all([
      loadFrontendArtifacts(),
      loadPublishedBuildVersions(),
    ]);
    return Response.json(
      {
        builds: publishedBuilds.builds,
        buildsError: publishedBuilds.error,
        artifacts: frontendArtifacts.artifacts,
        artifactsError: frontendArtifacts.error,
        fetchedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

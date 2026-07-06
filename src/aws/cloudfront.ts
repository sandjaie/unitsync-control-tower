/**
 * File: src/aws/cloudfront.ts
 * Purpose: Typed CloudFront invalidation for the static frontends. After an S3
 *   sync, only /index.html needs busting (fingerprinted assets are immutable
 *   and SPA 403/404→index.html is a CloudFront Function on the infra side).
 *   assertDistribution is the preflight reachability/permission probe.
 * Consumers: commands/deploy-frontend.ts, commands/status.ts, tests.
 * Feature: UnitSync deploy control tower — frontend CloudFront invalidation.
 */
import { CreateInvalidationCommand, GetDistributionCommand } from '@aws-sdk/client-cloudfront';
import type { AwsClients } from './clients.js';

/** Unique-per-run caller reference; short SHA + a monotonic index within the run
 * + a per-run nonce. The nonce is injected (kept pure/deterministic here) so a
 * genuine re-deploy of the same ref never collides with a prior CallerReference —
 * CloudFront treats a repeated CallerReference as an idempotent retry and returns
 * the OLD invalidation, which would leave edges serving stale /index.html. */
export function callerReference(sha: string, n: number, nonce: string): string {
  return `uct-${sha.slice(0, 7)}-${n}-${nonce}`;
}

/** Preflight: confirm the distribution exists and the role can read it. */
export async function assertDistribution(clients: AwsClients, distributionId: string): Promise<void> {
  try {
    await clients.cloudfront.send(new GetDistributionCommand({ Id: distributionId }));
  } catch (e) {
    throw new Error(
      `Cannot access CloudFront distribution '${distributionId}': ${(e as Error).message}\n` +
        `If this is AccessDenied, the app-deploy role is missing cloudfront perms — apply ` +
        `enable_frontend_deploy in the infra repo.`,
      { cause: e },
    );
  }
}

/** The distribution's propagation state for the status FRONTENDS section.
 * `enabled` is `DistributionConfig.Enabled` — `Distribution.Enabled` does NOT
 * exist in the SDK type. Reuses the same GetDistribution call assertDistribution
 * makes; both fields degrade to undefined if the SDK omits them. */
export async function distributionStatus(
  clients: AwsClients,
  id: string,
): Promise<{ status: string | undefined; enabled: boolean | undefined }> {
  const out = await clients.cloudfront.send(new GetDistributionCommand({ Id: id }));
  return { status: out.Distribution?.Status, enabled: out.Distribution?.DistributionConfig?.Enabled };
}

/** Invalidate exactly /index.html; returns the invalidation id for the audit log. */
export async function invalidateIndex(
  clients: AwsClients,
  distributionId: string,
  ref: string,
): Promise<string> {
  const out = await clients.cloudfront.send(
    new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: ref,
        Paths: { Quantity: 1, Items: ['/index.html'] },
      },
    }),
  );
  const id = out.Invalidation?.Id;
  if (!id) throw new Error(`CloudFront invalidation for ${distributionId} returned no id`);
  return id;
}

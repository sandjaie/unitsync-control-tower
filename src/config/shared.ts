/**
 * File: src/config/shared.ts
 * Purpose: Account-level constants shared across every env — currently the
 *   frontend artifacts S3 bucket, which lives in the shared AWS account that
 *   also owns the ECR repos. One per account (not per env), mirroring how
 *   ecr.registryAccountId is shared.
 * Consumers: build/frontend-artifact.ts, aws/artifacts.ts, commands/deploy-frontend.ts.
 * Feature: UnitSync deploy control tower — artifact split.
 */

/** The shared-account S3 bucket holding frontend build artifacts (per-env tars
 *  under frontend/<app>/<slug>-<sha7>-<env>.tar.gz). Reached by name from the
 *  env's own S3 client; access is gated by the bucket resource policy. The
 *  owning account is `ecr.registryAccountId` in config/environments.ts — not
 *  duplicated here, since nothing needs it as a bare value. */
export const ARTIFACTS_BUCKET = 'us-shared-ap-south-1-s3-artifacts-reg-01';

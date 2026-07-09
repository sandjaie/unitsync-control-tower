/**
 * File: src/config/shared.ts
 * Purpose: Account-level constants shared across every env — the shared AWS
 *   account that owns the ECR repos and the frontend artifacts S3 bucket. One
 *   per account (not per env), mirroring how ecr.registryAccountId is shared.
 * Consumers: build/frontend-artifact.ts, aws/artifacts.ts, commands/deploy-frontend.ts.
 * Feature: UnitSync deploy control tower — artifact split.
 */

/** The shared AWS account that owns the ECR repos and the artifacts bucket. */
export const SHARED_ACCOUNT = '494506752611';

/** The shared-account S3 bucket holding frontend build artifacts (per-env tars
 *  under frontend/<app>/<slug>-<sha7>-<env>.tar.gz). Reached by name from the
 *  env's own S3 client; access is gated by the bucket resource policy. */
export const ARTIFACTS_BUCKET = 'us-shared-ap-south-1-s3-artifacts-reg-01';

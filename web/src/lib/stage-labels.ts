/**
 * File: web/src/lib/stage-labels.ts
 * Purpose: Shared deploy-stage id → human label map for flight path and audit copy.
 * Consumers: web/src/lib/deploy-stages.ts, web/src/lib/audit-view.ts
 * Feature: UnitSync control tower web operations.
 */

const STAGE_LABELS: Record<string, string> = {
  gate: "configuration gate",
  preflight: "AWS preflight",
  download: "artifact download",
  build: "artifact prepare",
  sync: "S3 publish",
  invalidate: "CloudFront invalidation",
  "migration-plan": "database state check",
  "migration-safety": "migration safety review",
  "secret-preflight": "secret preflight",
  migrate: "database migration",
  register: "backend registration",
  roll: "ECS rollout",
  verify: "revision verification",
  smoke: "health checks",
  prune: "revision prune",
  "circuit-breaker-rollback": "circuit-breaker rollback",
  "post-roll-verify": "rollout verification",
  "rollout-timeout": "rollout timeout",
};

export function stageLabel(stage: string | undefined): string {
  if (!stage) return "unknown stage";
  return STAGE_LABELS[stage] ?? stage.replaceAll("-", " ");
}

import type { AuditRecord } from "../../../backend/src/audit.js";

export interface AuditView {
  readonly title: string;
  readonly version: string | null;
  readonly summary: string;
  readonly result: string;
  readonly facts: readonly { readonly label: string; readonly value: string }[];
}

const stageLabels: Record<string, string> = {
  gate: "configuration gate",
  preflight: "AWS preflight",
  build: "artifact download",
  sync: "S3 publish",
  invalidate: "CloudFront invalidation",
  "migration-safety": "migration safety review",
  "secret-preflight": "secret preflight",
  migrate: "database migration",
  roll: "ECS rollout",
  "circuit-breaker-rollback": "circuit-breaker rollback",
  "post-roll-verify": "rollout verification",
  "rollout-timeout": "rollout timeout",
  smoke: "health checks",
};

export function auditView(record: AuditRecord): AuditView {
  const artifact = record.artifact ? artifactIdentity(record.artifact) : null;
  const failedStage = record.failedStage ?? legacyFrontendStage(record.detail);
  const title = artifact
    ? `${artifact.app.toUpperCase()} frontend`
    : record.action === "migrate"
      ? "Database migrations"
      : record.action === "rollback"
        ? "Backend rollback"
        : record.action === "prune"
          ? "Task-definition cleanup"
          : record.images && record.images.length > 1
            ? "Backend + migrations"
            : "Backend service";
  const version = artifact?.version ?? record.sourceRefLabel ?? record.gitSha?.slice(0, 7) ?? null;
  const result = record.ok ? "Succeeded" : `Failed · ${stageLabel(failedStage)}`;

  return {
    title,
    version,
    result,
    summary: summary(record, artifact, failedStage),
    facts: facts(record),
  };
}

function summary(
  record: AuditRecord,
  artifact: { readonly app: string; readonly version: string } | null,
  failedStage: string | undefined,
): string {
  if (artifact) {
    if (record.detail?.includes(": deployed ") || record.detail?.includes(": failed at ")) {
      return sentence(record.detail);
    }
    if (record.ok) {
      const invalidation = record.detail?.match(/\binv=([^\s;]+)/)?.[1];
      return `Published ${artifact.version}${invalidation && invalidation !== "-" ? `; CloudFront invalidation ${invalidation} started` : ""}.`;
    }
    return `Stopped during ${stageLabel(failedStage)}.${thrownDetail(record.detail)}`;
  }

  if (record.action === "deploy") {
    if (record.ok) {
      return `${revision(record.deployedTaskDef) ?? "The selected revision"} is live and passed health checks.`;
    }
    const rollback = revision(record.rolledBackTo);
    return `Stopped during ${stageLabel(failedStage)}${rollback ? `; ECS returned to ${rollback}` : ""}.${thrownDetail(record.detail)}`;
  }
  if (record.action === "migrate") {
    return record.ok
      ? "The selected Flyway release completed successfully."
      : `Migration stopped during ${stageLabel(failedStage)}.${thrownDetail(record.detail)}`;
  }
  if (record.action === "rollback") {
    const from = revision(record.preDeployLive);
    const to = revision(record.rolledBackTo);
    return record.ok
      ? `Service moved${from ? ` from ${from}` : ""}${to ? ` to ${to}` : " to the previous revision"}.`
      : `Rollback did not verify.${thrownDetail(record.detail)}`;
  }
  return record.detail ? sentence(record.detail) : record.ok ? "Cleanup completed." : "Cleanup failed.";
}

function facts(record: AuditRecord): { label: string; value: string }[] {
  const values: { label: string; value: string | undefined }[] = [
    { label: "Environment", value: record.env },
    { label: "Source commit", value: record.gitSha },
    { label: "Artifact", value: record.artifact },
    { label: "Backend image", value: shortDigest(record.images?.[0]) },
    { label: "Migration image", value: shortDigest(record.images?.[1]) },
    { label: "Previous revision", value: revision(record.preDeployLive) },
    { label: "Deployed revision", value: revision(record.deployedTaskDef) },
    { label: "Rolled back to", value: revision(record.rolledBackTo) },
  ];
  return values.flatMap(({ label, value }) => value ? [{ label, value }] : []);
}

function artifactIdentity(key: string): { app: string; version: string } {
  const parts = key.split("/");
  return {
    app: parts[1] ?? "frontend",
    version: (parts.at(-1) ?? key).replace(/\.tar\.gz$/, ""),
  };
}

function legacyFrontendStage(detail: string | undefined): string | undefined {
  return detail?.match(/^(?:cac|platform):([^\s;]+)/)?.[1]?.replace("ok", "") || undefined;
}

function stageLabel(stage: string | undefined): string {
  if (!stage) return "unknown stage";
  return stageLabels[stage] ?? stage.replaceAll("-", " ");
}

function revision(arn: string | undefined): string | undefined {
  return arn?.split("/").at(-1);
}

function shortDigest(image: string | undefined): string | undefined {
  const digest = image?.match(/sha256:([0-9a-f]+)/)?.[1];
  return digest ? `sha256:${digest.slice(0, 12)}` : undefined;
}

function thrownDetail(detail: string | undefined): string {
  return detail?.startsWith("threw: ") ? ` ${sentence(detail.slice(7))}` : "";
}

function sentence(value: string): string {
  const trimmed = value.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

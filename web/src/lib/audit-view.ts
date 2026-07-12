import type { AuditRecord } from "../../../dist/backend/src/audit.js";
import { stageLabel } from "./stage-labels";

export interface AuditView {
  readonly title: string;
  readonly version: string | null;
  readonly summary: string;
  readonly result: string;
  readonly facts: readonly { readonly label: string; readonly value: string }[];
}

interface FrontendAudit {
  readonly components: readonly string[];
  readonly version: string;
}

type SummaryRenderer = (record: AuditRecord, failedStage: string | undefined) => string;

const ACTION_SUMMARIES: Readonly<Record<AuditRecord["action"], SummaryRenderer>> = {
  deploy: deploySummary,
  migrate: migrateSummary,
  rollback: rollbackSummary,
  prune: pruneSummary,
};

export function auditView(record: AuditRecord): AuditView {
  const frontend = frontendAudit(record);
  const failedStage = record.failedStage ?? legacyFrontendDetail(record.detail).failedStage ?? fallbackFailedStage(record);

  return {
    title: auditTitle(record, frontend),
    version: auditVersion(record, frontend),
    result: record.ok ? "Succeeded" : `Failed · ${stageLabel(failedStage)}`,
    summary: summary(record, frontend, failedStage),
    facts: facts(record),
  };
}

function frontendAudit(record: AuditRecord): FrontendAudit | null {
  const artifact = record.artifact ? artifactIdentity(record.artifact) : null;
  const components = frontendComponents(record, artifact);
  if (components.length === 0) return null;
  return {
    components,
    version: artifact?.version ?? record.sourceRefLabel ?? record.gitSha?.slice(0, 7) ?? "Unversioned release",
  };
}

function frontendComponents(
  record: AuditRecord,
  artifact: { readonly app: string; readonly version: string } | null,
): readonly string[] {
  const recordedFrontends = record.components?.filter((component) => component === "cac" || component === "platform") ?? [];
  const legacyFrontend = legacyFrontendDetail(record.detail);
  return artifact
    ? [artifact.app]
    : recordedFrontends.length
      ? [...new Set(recordedFrontends)]
      : legacyFrontend.components;
}

function auditTitle(record: AuditRecord, frontend: FrontendAudit | null): string {
  if (frontend) return frontendTitle(frontend.components);
  if (record.action === "migrate") return "Database migrations";
  if (record.action === "rollback") return "Backend rollback";
  if (record.action === "prune") return "Task-definition cleanup";
  return record.images && record.images.length > 1 ? "Backend + migrations" : "Backend service";
}

function auditVersion(record: AuditRecord, frontend: FrontendAudit | null): string | null {
  return frontend?.version ?? record.sourceRefLabel ?? record.gitSha?.slice(0, 7) ?? null;
}

function summary(
  record: AuditRecord,
  frontend: FrontendAudit | null,
  failedStage: string | undefined,
): string {
  return frontend ? frontendSummary(record, frontend, failedStage) : ACTION_SUMMARIES[record.action](record, failedStage);
}

function frontendSummary(record: AuditRecord, frontend: FrontendAudit, failedStage: string | undefined): string {
  if (record.detail?.includes(": deployed ") || record.detail?.includes(": failed at ")) {
    return sentence(record.detail);
  }
  if (!record.ok) return `Stopped during ${stageLabel(failedStage)}.${thrownDetail(record.detail)}`;
  const invalidation = record.detail?.match(/\binv=([^\s;]+)/)?.[1];
  return `Published ${frontend.version}${invalidation && invalidation !== "-" ? `; CloudFront invalidation ${invalidation} started` : ""}.`;
}

function deploySummary(record: AuditRecord, failedStage: string | undefined): string {
  if (record.ok) {
    return `${revision(record.deployedTaskDef) ?? "The selected revision"} is live and passed health checks.`;
  }
  const rollback = revision(record.rolledBackTo);
  return `Stopped during ${stageLabel(failedStage)}${rollback ? `; ECS returned to ${rollback}` : ""}.${thrownDetail(record.detail)}`;
}

function migrateSummary(record: AuditRecord, failedStage: string | undefined): string {
  return record.ok
    ? "The selected Flyway release completed successfully."
    : `Migration stopped during ${stageLabel(failedStage)}.${thrownDetail(record.detail)}`;
}

function rollbackSummary(record: AuditRecord): string {
  const from = revision(record.preDeployLive);
  const to = revision(record.rolledBackTo);
  return record.ok
    ? `Service moved${from ? ` from ${from}` : ""}${to ? ` to ${to}` : " to the previous revision"}.`
    : `Rollback did not verify.${thrownDetail(record.detail)}`;
}

function pruneSummary(record: AuditRecord): string {
  return record.detail ? sentence(record.detail) : record.ok ? "Cleanup completed." : "Cleanup failed.";
}

function facts(record: AuditRecord): { label: string; value: string }[] {
  const values: { label: string; value: string | undefined }[] = [
    { label: "Environment", value: record.env },
    { label: "Source commit", value: record.gitSha },
    { label: "Artifact", value: record.artifact },
    ...(record.action === "migrate"
      ? [{ label: "Migration image", value: record.images?.[0] }]
      : [
          { label: "Backend image", value: record.images?.[0] },
          { label: "Migration image", value: record.images?.[1] },
        ]),
    { label: "Previous revision", value: record.preDeployLive },
    { label: "Deployed revision", value: record.deployedTaskDef },
    {
      label: record.action === "rollback" && !record.ok ? "Attempted rollback target" : "Rolled back to",
      value: record.rolledBackTo,
    },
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

function legacyFrontendDetail(detail: string | undefined): {
  readonly components: readonly ("cac" | "platform")[];
  readonly failedStage?: string;
} {
  const segments = detail?.split(/;\s*(?=(?:cac|platform):)/) ?? [];
  const parsed = segments.flatMap((segment) => {
    const match = segment.match(/^(cac|platform):\s*([^\s;]+)/);
    return match ? [{ component: match[1] as "cac" | "platform", state: match[2] ?? "" }] : [];
  });
  const failed = parsed.find(({ state }) => state !== "ok" && state !== "deployed");
  const currentFailure = failed && segments
    .find((segment) => segment.startsWith(`${failed.component}:`))
    ?.match(/:\s*failed at ([^\s;]+)/)?.[1];
  return {
    components: [...new Set(parsed.map(({ component }) => component))],
    ...(failed ? { failedStage: currentFailure ?? failed.state } : {}),
  };
}

function frontendLabel(component: string): string {
  return component === "cac" ? "CAC" : "Platform";
}

function frontendTitle(components: readonly string[]): string {
  return components.length > 1
    ? `${components.map(frontendLabel).join(" + ")} frontends`
    : `${frontendLabel(components[0] ?? "platform")} frontend`;
}

function fallbackFailedStage(record: AuditRecord): string | undefined {
  if (record.ok) return undefined;
  if (record.action === "rollback") return "rollback verification";
  if (record.action === "prune") return "task-definition cleanup";
  if (record.detail?.startsWith("threw: ")) return "operation error";
  return undefined;
}

function revision(arn: string | undefined): string | undefined {
  return arn?.split("/").at(-1);
}

function thrownDetail(detail: string | undefined): string {
  return detail?.startsWith("threw: ") ? ` ${sentence(detail.slice(7))}` : "";
}

function sentence(value: string): string {
  const trimmed = value.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

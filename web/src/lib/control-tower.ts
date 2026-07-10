import "server-only";

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { auditLogPath, type AuditRecord } from "../../../dist/backend/src/audit.js";
import { makeClients } from "../../../dist/backend/src/aws/clients.js";
import { recentLogs, type LogLine } from "../../../dist/backend/src/aws/logs.js";
import { listArtifacts } from "../../../dist/backend/src/aws/artifacts.js";
import { listPublishedBuildVersions, type PublishedBuildVersion } from "../../../dist/backend/src/aws/ecr.js";
import { flywayTagsForBuildVersions } from "../../../dist/backend/src/build/release-pair.js";
import { fetchStatusSnapshot, type StatusSnapshot } from "../../../dist/backend/src/commands/status.js";
import { resolveEnv } from "../../../dist/backend/src/config/environments.js";

const environment = resolveEnv("staging");
const rootPackage = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../package.json"), "utf8"),
) as { version: string };

export function loadShellChrome(): { region: string; version: string } {
  return { region: environment.region, version: rootPackage.version };
}

export async function loadOverview(): Promise<{
  environment: typeof environment;
  status: StatusSnapshot | null;
  error: string | null;
  latestAudit: AuditRecord | null;
}> {
  const [status, audits] = await Promise.all([
    settle(() => fetchStatusSnapshot(makeClients(environment), environment)),
    loadAudits(1),
  ]);
  return {
    environment,
    status: status.data,
    error: status.error,
    latestAudit: audits[0] ?? null,
  };
}

export async function loadRecentLogs(minutes = 30): Promise<{
  lines: LogLine[];
  error: string | null;
}> {
  const result = await settle(() => recentLogs(makeClients(environment), environment, minutes * 60 * 1000));
  return { lines: result.data ?? [], error: result.error };
}

export async function loadAudits(
  options: number | { readonly limit?: number; readonly sinceDays?: number } = 50,
): Promise<AuditRecord[]> {
  const limit = typeof options === "number" ? options : options.limit ?? 50;
  const sinceDays = typeof options === "number" ? undefined : options.sinceDays;
  try {
    const content = await readFile(auditLogPath(), "utf8");
    const newestFirst = content
      .trim()
      .split("\n")
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as AuditRecord];
        } catch {
          return [];
        }
      })
      .reverse();

    if (sinceDays != null) {
      const cutoff = Date.now() - sinceDays * 86_400_000;
      return newestFirst.filter((record) => Date.parse(record.timestamp) >= cutoff);
    }
    return newestFirst.slice(0, limit);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export interface FrontendArtifactOption {
  readonly key: string;
  readonly app: "cac" | "platform";
  readonly version: string | null;
  readonly builtAt: string | null;
}

export async function loadFrontendArtifacts(): Promise<{
  artifacts: FrontendArtifactOption[];
  error: string | null;
}> {
  const result = await settle(async () => {
    const clients = makeClients(environment);
    const rows = await Promise.all([
      listArtifacts(clients, "cac", environment.key, null),
      listArtifacts(clients, "platform", environment.key, null),
    ]);
    return rows.flat().map((row) => ({
      key: row.key,
      app: row.app,
      version: row.version,
      builtAt: row.builtAt?.toISOString() ?? null,
    }));
  });
  return { artifacts: result.data ?? [], error: result.error };
}

export async function loadPublishedBuildVersions(): Promise<{
  builds: PublishedBuildVersion[];
  error: string | null;
}> {
  const result = await settle(() => listPublishedBuildVersions(makeClients(environment), environment, flywayTagsForBuildVersions, null));
  return { builds: result.data ?? [], error: result.error };
}

export function loadResourceGroups() {
  return [
    {
      label: "Environment",
      items: [
        ["Account", environment.accountId],
        ["Region", environment.region],
        ["AWS profile", environment.profile],
        ["API host", environment.api.baseHost],
      ],
    },
    {
      label: "Compute",
      items: [
        ["ECS cluster", environment.ecs.cluster],
        ["Backend service", environment.ecs.service],
        ["Backend task", environment.ecs.backendTaskFamily],
        ["Flyway task", environment.ecs.flywayTaskFamily],
      ],
    },
    {
      label: "Data",
      items: [
        ["RDS instance", environment.rds.instanceId],
        ["Database", environment.rds.database],
        ["Valkey endpoint", environment.redis.endpoint],
        ["Runtime secret", environment.secrets.runtimeArn],
      ],
    },
    {
      label: "Delivery",
      items: [
        ["ECR registry", environment.ecr.registry],
        ["Backend repository", environment.ecr.backendRepo],
        ["Migrate repository", environment.ecr.migrateRepo],
        ["Frontend deploys", environment.frontends.deployEnabled ? "Enabled" : "Disabled"],
      ],
    },
  ] as const;
}

async function settle<T>(operation: () => Promise<T>): Promise<{ data: T | null; error: string | null }> {
  try {
    return { data: await operation(), error: null };
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : String(error) };
  }
}

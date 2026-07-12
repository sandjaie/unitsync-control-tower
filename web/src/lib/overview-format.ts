/**
 * File: web/src/lib/overview-format.ts
 * Purpose: Formatting helpers for the live control overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx, web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-frontends.tsx, web/src/components/overview/overview-header.tsx, web/src/components/overview/overview-latest-operation.tsx, web/src/components/overview/overview-metrics.tsx, web/src/components/overview/overview-service-config.tsx, tests/overview-format.test.ts
 * Feature: UnitSync control tower overview.
 */

/** Matches backend/src/build/release-pair.ts version→commit extraction. */
const VERSION_COMMIT = /\.g([0-9a-f]{7,40})$/i;

export const STALE_AFTER_MS = 5 * 60 * 1000;

export function shortResource(value?: string): string {
  return value?.split("/").at(-1) ?? "—";
}

export function imageRepository(value?: string): string {
  return value?.split("@")[0]?.split("/").at(-1) ?? "—";
}

export function dockerImageName(ref?: string, tag?: string | null): string {
  const repository = imageRepository(ref);
  return tag ? `${repository}:${tag}` : repository;
}

export function dockerImageRef(ref?: string, tag?: string | null): string {
  if (!ref) return "—";
  const repository = ref.split("@")[0];
  return tag ? `${repository}:${tag}` : ref;
}

export function shortDigest(value?: string | null): string {
  return value ? `${value.slice(0, 19)}…` : "—";
}

export function formatResources(cpu?: string, memory?: string): string {
  const cpuUnits = Number(cpu);
  const memoryMib = Number(memory);
  const cpuLabel = Number.isFinite(cpuUnits) ? `${cpuUnits / 1024} vCPU` : (cpu ?? "— CPU");
  const memoryLabel = Number.isFinite(memoryMib) ? `${memoryMib / 1024} GiB` : (memory ?? "— memory");
  return `${cpuLabel} · ${memoryLabel}`;
}

export function formatTime(value?: string): string {
  return value ? new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "—";
}

export function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function shortCommitFromVersion(version?: string | null): string | null {
  if (!version) return null;
  return version.match(VERSION_COMMIT)?.[1]?.slice(0, 7) ?? null;
}

export function imageShortCommit(image: { sha?: string | null; tag?: string | null } | null | undefined): string {
  if (image?.sha) return image.sha.slice(0, 7);
  return shortCommitFromVersion(image?.tag) ?? "—";
}

export function frontendAppLabel(key: string): string {
  if (key.toLowerCase() === "cac") return "CAC";
  return key.charAt(0).toUpperCase() + key.slice(1).toLowerCase();
}

export function formatRelativeAge(iso: string, nowMs: number = Date.now()): string {
  const ageMs = Math.max(0, nowMs - Date.parse(iso));
  if (!Number.isFinite(ageMs)) return "unknown";
  const seconds = Math.floor(ageMs / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function snapshotAgeTone(iso: string | null | undefined, nowMs: number = Date.now()): "ok" | "warn" {
  if (!iso) return "warn";
  const ageMs = nowMs - Date.parse(iso);
  if (!Number.isFinite(ageMs)) return "warn";
  return ageMs >= STALE_AFTER_MS ? "warn" : "ok";
}

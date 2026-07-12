/**
 * File: web/src/lib/overview-format.ts
 * Purpose: Formatting helpers for the live control overview dashboard.
 * Consumers: web/src/components/overview/overview-dashboard.tsx, web/src/components/overview/overview-ecs-runtime.tsx, web/src/components/overview/overview-frontends.tsx, web/src/components/overview/overview-latest-operation.tsx, web/src/components/overview/overview-metrics.tsx, web/src/components/overview/overview-service-config.tsx
 * Feature: UnitSync control tower overview.
 */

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

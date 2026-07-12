/**
 * File: cli/src/commands/artifact-rows.ts
 * Purpose: Map backend artifact records into fallback CLI picker rows.
 * Consumers: cli/src/commands/rollback.ts, cli/src/ui/shell/run-deploy-from-artifact.ts
 * Feature: UnitSync control tower fallback CLI.
 */

import { basename } from 'node:path';
import type { ArtifactRow } from '../../../backend/src/aws/artifacts.js';
import { relativeAge } from '../ui/dashboard/snapshot-diff.js';
import type { PickerRow } from '../ui/list-picker/list-picker-state.js';

export function artifactPickerRows(rows: ArtifactRow[], nowMs: number): PickerRow[] {
  return newestFirst(rows).map((row, index) => ({
    id: row.key,
    label: labelFor(row),
    badges: [`built ${row.builtAt ? relativeAge(row.builtAt.toISOString(), nowMs) : '—'}`, row.env],
    selectable: true,
    selected: index === 0,
  }));
}

export function rollbackArtifactRows(rows: ArtifactRow[], liveKey: string | null, nowMs: number): PickerRow[] {
  const sorted = newestFirst(rows);
  const firstNonLive = sorted.find((row) => row.key !== liveKey)?.key;
  return sorted.map((row) => {
    const isLive = row.key === liveKey;
    return {
      id: row.key,
      label: labelFor(row),
      badges: [
        ...(isLive ? ['LIVE'] : []),
        `built ${row.builtAt ? relativeAge(row.builtAt.toISOString(), nowMs) : '—'}`,
        row.env,
      ],
      selectable: !isLive,
      selected: row.key === firstNonLive,
    };
  });
}

function newestFirst(rows: ArtifactRow[]): ArtifactRow[] {
  return [...rows].sort((a, b) => (b.builtAt?.getTime() ?? 0) - (a.builtAt?.getTime() ?? 0));
}

function labelFor(row: ArtifactRow): string {
  const stem = basename(row.key).replace(/\.tar\.gz$/, '');
  // Canonical non-release versions end in `.g<short-sha>`. The metadata may
  // be a release version, so use the key as the stable provenance fallback.
  const short = /\.g([0-9a-f]{7})$/i.exec(stem)?.[1] ?? row.version ?? stem;
  return `${row.app} · ${row.version ?? stem} (${short})`;
}

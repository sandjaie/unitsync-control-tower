/**
 * File: backend/src/build/release-pair.ts
 * Purpose: Derive a published backend version's matching Flyway content tag.
 * Consumers: backend/src/control-tower.ts
 * Feature: UnitSync deploy control tower — immutable backend/Flyway pairing.
 */

import { flywayTag } from './docker.js';
import { ensureManagedClone, managedClonePath, materializeSourceRefFrom, resolveRef, type SourceRef } from './source-ref.js';

export function sourceRequestForBuildVersion(
  version: string,
): { readonly kind: 'custom'; readonly value: string } | { readonly kind: 'release'; readonly tag: string } {
  const commit = version.match(/\.g([0-9a-f]{7})$/i)?.[1];
  return commit ? { kind: 'custom', value: commit } : { kind: 'release', tag: `v${version}` };
}

export async function flywayTagForBuildVersion(version: string): Promise<string> {
  return (await flywayTagsForBuildVersions([version])).get(version)!;
}

/** Resolve all source commits from one refreshed mirror; the ECR catalog can
 * contain many backend versions and must not race concurrent `git fetch`es. */
export async function flywayTagsForBuildVersions(versions: readonly string[]): Promise<Map<string, string>> {
  await ensureManagedClone();
  const clone = managedClonePath();
  const tags = new Map<string, string>();
  for (const version of versions) {
    const request = sourceRequestForBuildVersion(version);
    const value = request.kind === 'custom' ? request.value : request.tag;
    const sha = await resolveRef(clone, value);
    const source: SourceRef = request.kind === 'custom'
      ? { kind: 'custom', value, sha, label: value }
      : { kind: 'release', tag: value, sha, label: value };
    tags.set(version, await flywayTag(await materializeSourceRefFrom(clone, source)));
  }
  return tags;
}

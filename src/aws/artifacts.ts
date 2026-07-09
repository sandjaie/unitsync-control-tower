/**
 * File: src/aws/artifacts.ts
 * Purpose: The frontend artifact CONSUMER side — page through the shared
 *   artifacts bucket under frontend/<app>/, keep only the requested env's
 *   tars, sort newest-first, and head each surviving key for its provenance
 *   metadata (version, built-at); then GetObject + untar a chosen key to a
 *   fresh temp dir for the deploy step. Read-only counterpart to
 *   build/frontend-artifact.ts's uploadArtifact. Also maps listed rows to
 *   list-picker rows for the shell's deploy-from-artifact screen.
 * Consumers: commands/deploy-frontend.ts, commands/rollback.ts, ui/shell/Shell.tsx, tests.
 * Feature: UnitSync deploy control tower — artifact split.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { AwsClients } from './clients.js';
import { headObject } from './s3.js';
import { ARTIFACTS_BUCKET } from '../config/shared.js';
import type { FrontendAppKey, EnvKey } from '../config/environments.js';
import { relativeAge } from '../ui/dashboard/snapshot-diff.js';
import type { PickerRow } from '../ui/list-picker/list-picker-state.js';

export interface ArtifactRow {
  readonly key: string;
  readonly app: FrontendAppKey;
  readonly version: string | null;
  readonly builtAt: Date | undefined;
  readonly env: string;
}

/** List the last `limit` artifacts for `app`/`env`, newest first, each with its
 *  stamped version read back via HeadObject. Mirrors the ListObjectsV2
 *  pagination loop in s3.ts's syncDir. */
export async function listArtifacts(
  clients: AwsClients,
  app: FrontendAppKey,
  env: EnvKey,
  limit = 10,
): Promise<ArtifactRow[]> {
  const prefix = `frontend/${app}/`;
  const suffix = `-${env}.tar.gz`;
  const found: { key: string; lastModified: Date | undefined }[] = [];
  let continuationToken: string | undefined;
  do {
    const input: { Bucket: string; Prefix: string; ContinuationToken?: string } = {
      Bucket: ARTIFACTS_BUCKET,
      Prefix: prefix,
      ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
    };
    const page = await clients.s3.send(new ListObjectsV2Command(input));
    for (const obj of page.Contents ?? []) {
      if (obj.Key?.endsWith(suffix)) found.push({ key: obj.Key, lastModified: obj.LastModified });
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);

  found.sort((a, b) => (b.lastModified?.getTime() ?? 0) - (a.lastModified?.getTime() ?? 0));
  const top = found.slice(0, limit);

  const rows: ArtifactRow[] = [];
  for (const { key } of top) {
    const { metadata, lastModified } = await headObject(clients, ARTIFACTS_BUCKET, key);
    rows.push({ key, app, version: metadata['uct-version'] ?? null, builtAt: lastModified, env });
  }
  return rows;
}

/** The key's basename minus the `.tar.gz` extension, e.g.
 *  `develop-bbb2222-staging` — used as the label fallback when no version is
 *  stamped. */
function keyStem(key: string): string {
  return basename(key).replace(/\.tar\.gz$/, '');
}

/** sha7 out of an artifact key's stem `<slug>-<sha7>-<env>.tar.gz` — the
 *  second-to-last dash segment before the trailing env (matches artifactKey's
 *  own `${tagPrefix}-${sha.slice(0,7)}-${env}` shape in frontend-artifact.ts).
 *  For a `local` key with a content hash (`local-<sha7>-<contenthash8>-<env>`)
 *  this segment is the content hash, not the sha7 — intentional: it's only used
 *  for the picker label suffix, and showing the content hash there disambiguates
 *  dirty local builds sharing one HEAD sha (see artifactKey's JSDoc). */
function sha7(key: string): string {
  const parts = keyStem(key).split('-');
  return parts.length >= 2 ? (parts[parts.length - 2] as string) : keyStem(key);
}

/** Map listed artifact rows to picker rows: newest-first, a legible label
 *  (version when stamped, else the key stem — never a bare hash alone), a
 *  "built <age>"/env badge pair, all selectable (the rollback LIVE-lock does
 *  not apply to artifacts), newest row pre-selected. */
export function artifactPickerRows(rows: ArtifactRow[], nowMs: number): PickerRow[] {
  const sorted = [...rows].sort((a, b) => (b.builtAt?.getTime() ?? 0) - (a.builtAt?.getTime() ?? 0));
  return sorted.map((r, i) => ({
    id: r.key,
    label: `${r.app} · ${r.version ?? keyStem(r.key)} (${sha7(r.key)})`,
    badges: [`built ${r.builtAt ? relativeAge(r.builtAt.toISOString(), nowMs) : '—'}`, r.env],
    selectable: true,
    selected: i === 0,
  }));
}

/** The key of the row whose `version` matches the currently-live `index.html`
 *  `uct-version` metadata, or null if no row matches (or there is no live
 *  version yet). */
export function liveArtifactKey(rows: ArtifactRow[], liveVersion: string | null): string | null {
  if (liveVersion === null) return null;
  return rows.find((r) => r.version === liveVersion)?.key ?? null;
}

/** Like artifactPickerRows, but the row matching `liveKey` gets a LIVE badge
 *  and is locked (you cannot roll back to what is already live) — mirrors
 *  rollbackPickerRows's badge/lock/preselect logic in rollback.ts. */
export function rollbackArtifactRows(rows: ArtifactRow[], liveKey: string | null, nowMs: number): PickerRow[] {
  const sorted = [...rows].sort((a, b) => (b.builtAt?.getTime() ?? 0) - (a.builtAt?.getTime() ?? 0));
  const firstNonLive = sorted.find((r) => r.key !== liveKey)?.key;
  return sorted.map((r) => {
    const isLive = r.key === liveKey;
    return {
      id: r.key,
      label: `${r.app} · ${r.version ?? keyStem(r.key)} (${sha7(r.key)})`,
      badges: [
        ...(isLive ? ['LIVE'] : []),
        `built ${r.builtAt ? relativeAge(r.builtAt.toISOString(), nowMs) : '—'}`,
        r.env,
      ],
      selectable: !isLive,
      selected: r.key === firstNonLive,
    };
  });
}

/** GetObject `key` from the shared artifacts bucket and untar it into a fresh
 *  `mkdtemp` dir, returning that dir. Mirrors docker.ts's mkdtemp+spawn shape.
 *  Caller owns cleanup (rm the returned dir once done with it). */
export async function downloadAndUnpack(clients: AwsClients, key: string): Promise<string> {
  const out = await clients.s3.send(new GetObjectCommand({ Bucket: ARTIFACTS_BUCKET, Key: key }));
  if (!out.Body) throw new Error(`Artifact ${key} has no body in ${ARTIFACTS_BUCKET}.`);
  const bytes = await out.Body.transformToByteArray();

  const outDir = await mkdtemp(join(tmpdir(), 'uct-artifact-'));
  try {
    const tarFile = join(outDir, 'artifact.tar.gz');
    await writeFile(tarFile, bytes);

    // No -P: every tar we support (GNU, bsdtar, busybox) strips a leading '/'
    // and refuses '..' members by default, so a crafted artifact cannot escape
    // outDir. The non-zero exit below is what enforces that — don't drop it.
    await new Promise<void>((res, rej) => {
      const child = spawn('tar', ['-xzf', tarFile, '-C', outDir], { stdio: 'inherit' });
      child.on('error', rej);
      child.on('close', (code) => (code === 0 ? res() : rej(new Error(`tar exited ${code}`))));
    });
    // Drop the tarball now that it's unpacked — only the extracted tree should
    // remain under the single dir the caller cleans up (no second leaked mkdtemp).
    await rm(tarFile, { force: true });
    return outDir;
  } catch (err) {
    // We created outDir but never handed it back, so the caller's cleanup can't
    // see it. Own it here rather than leaking a temp dir per failed unpack.
    await rm(outDir, { recursive: true, force: true });
    throw err;
  }
}

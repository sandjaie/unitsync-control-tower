/**
 * File: backend/src/build/deployment-env.ts
 * Purpose: Invoke UnitSync's own deployment-identity module so every Control
 *   Tower build uses the app-owned version, branch slug, and commit identity.
 * Consumers: backend/src/build/docker.ts, backend/src/build/frontend-artifact.ts, backend/src/build/frontend-identity.ts, backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts
 * Feature: UnitSync build version identity.
 */

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { SourceRef } from './source-ref.js';
import { cleanGitEnv } from './source-ref.js';

const execFileAsync = promisify(execFile);

export interface BuildIdentityEnv {
  readonly UNITSYNC_SOURCE_REF: string;
  readonly UNITSYNC_COMMIT_SHA: string;
  readonly UNITSYNC_VERSION: string;
  readonly [key: string]: string;
}

export interface ResolvedBuildIdentity {
  readonly env: BuildIdentityEnv;
  readonly sourceSlug: string;
}

interface UnitSyncIdentity {
  readonly version?: unknown;
  readonly source?: unknown;
  readonly sourceSlug?: unknown;
  readonly commit?: unknown;
}

const IDENTITY_PROGRAM = `
  const { pathToFileURL } = await import('node:url');
  const [script, root] = process.argv.slice(1);
  const { deploymentIdentity } = await import(pathToFileURL(script).href);
  process.stdout.write(JSON.stringify(deploymentIdentity('backend', root)));
`;

/** Resolve the exact identity emitted by UnitSync's app-repo script. Managed
 * worktrees are detached, so we supply the operator's selected ref as the
 * script's documented env-first source override while deliberately clearing
 * every inherited version/commit override. */
export async function resolveBuildIdentity(
  ref: SourceRef,
  worktreeRoot: string,
): Promise<ResolvedBuildIdentity> {
  const environment = cleanIdentityEnv(ref);
  const script = join(worktreeRoot, 'scripts', 'deployment-identity.mjs');
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(process.execPath, ['--input-type=module', '--eval', IDENTITY_PROGRAM, script, worktreeRoot], {
      cwd: worktreeRoot,
      env: environment,
      encoding: 'utf8',
    }));
  } catch (error) {
    throw new Error(
      `UnitSync deployment identity could not be derived from '${script}'. ` +
        `Select a ref containing scripts/deployment-identity.mjs. ${(error as Error).message}`,
      { cause: error },
    );
  }

  let identity: UnitSyncIdentity;
  try {
    identity = JSON.parse(stdout) as UnitSyncIdentity;
  } catch {
    throw new Error('UnitSync deployment identity returned invalid JSON.');
  }
  if (
    typeof identity.version !== 'string' ||
    typeof identity.source !== 'string' ||
    typeof identity.sourceSlug !== 'string' ||
    typeof identity.commit !== 'string'
  ) {
    throw new Error('UnitSync deployment identity returned incomplete version metadata.');
  }
  return {
    env: {
      UNITSYNC_VERSION: identity.version,
      UNITSYNC_SOURCE_REF: identity.source,
      UNITSYNC_COMMIT_SHA: identity.commit,
    },
    sourceSlug: identity.sourceSlug,
  };
}

export async function sourceRefToBuildEnv(ref: SourceRef, worktreeRoot: string): Promise<BuildIdentityEnv> {
  return (await resolveBuildIdentity(ref, worktreeRoot)).env;
}

function cleanIdentityEnv(ref: SourceRef): NodeJS.ProcessEnv {
  const env = cleanGitEnv();
  delete env.UNITSYNC_VERSION;
  delete env.UNITSYNC_SOURCE_REF;
  delete env.UNITSYNC_COMMIT_SHA;
  delete env.GIT_SHA;

  const source = selectedSource(ref);
  if (source) env.UNITSYNC_SOURCE_REF = source;
  return env;
}

function selectedSource(ref: SourceRef): string | null {
  switch (ref.kind) {
    case 'develop':
      return 'develop';
    case 'branch':
      return ref.name;
    case 'custom':
      return ref.value;
    case 'release':
      return ref.tag;
    case 'local':
      return null;
  }
}

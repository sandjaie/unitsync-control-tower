/**
 * File: backend/src/build/frontends.ts
 * Purpose: Local frontend build helpers for the UnitSync apps (producer side
 *   of the artifact split). Installs deps (npm ci/install — the build worktree
 *   is a clean checkout with no node_modules), runs the app-repo build scripts,
 *   bakes each app's per-env VITE_* into the build process env, and reports the
 *   output directories for packing/upload by build.ts / frontend-artifact.ts.
 *   Deploy (download → S3 sync → CloudFront invalidation) lives in
 *   commands/deploy-frontend.ts and never calls this module.
 * Consumers: backend/src/commands/build.ts
 * Feature: UnitSync deploy control tower — frontend local builds.
 */

import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import type { FrontendApp, FrontendAppKey } from '../config/environments.js';

const FRONTEND_LABELS: Record<FrontendAppKey, string> = { cac: 'CAC', platform: 'Platform Admin' };

/** Run npm, streaming output; reject on non-zero exit. When `onLine` is given,
 * stdout/stderr are piped (instead of inherited) and each line is forwarded to
 * it — the seam that lets the Ink LogPane capture build output instead of it
 * spilling raw to the terminal. */
function runNpm(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  onLine?: (line: string) => void,
): Promise<void> {
  return new Promise((res, rej) => {
    const std = onLine ? 'pipe' : 'inherit';
    const child = spawn('npm', [...args], { cwd, stdio: ['inherit', std, std], env });
    if (onLine) {
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream) continue;
        createInterface({ input: stream }).on('line', (line) => onLine(line));
      }
    }
    child.on('error', rej);
    child.on('close', (code) =>
      code === 0 ? res() : rej(new Error(`npm ${args.join(' ')} exited ${code}`)),
    );
  });
}

/** Merge an app's baked VITE_* over a base env (defaults to process.env). */
export function buildEnvFor(
  viteEnv: Readonly<Record<string, string>>,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  // Strip ambient VITE_* so the deploy config is the ONLY source of baked
  // frontend env — an operator's local/prod VITE_* must never leak into a
  // staging bundle. Non-VITE vars (PATH, HOME, …) pass through unchanged.
  // ProcessEnv is augmented by some consumers (Next.js requires NODE_ENV in
  // its ambient type) even though Node allows an empty env object. Build the
  // dictionary incrementally and return the shared Node shape.
  const cleaned = {} as NodeJS.ProcessEnv;
  for (const [k, v] of Object.entries(base)) {
    if (!k.startsWith('VITE_')) cleaned[k] = v;
  }
  return { ...cleaned, ...viteEnv };
}

/** The npm install command for a freshly-checked-out app dir: `ci` when a
 * committed lockfile is present (clean, reproducible, pinned), else `install`.
 * `uct` builds frontends inside a fresh git worktree of the chosen ref, which
 * has NO node_modules — without this the build fails with `vite: command not
 * found`. Exported for unit testing. */
export function installArgsFor(appDir: string): readonly string[] {
  const hasLock = existsSync(join(appDir, 'package-lock.json'));
  return hasLock ? ['ci'] : ['install'];
}

/** Build one frontend app from `root`, VITE_* baked in; return its output dir.
 * Installs deps first (the worktree is a clean checkout with no node_modules).
 * `extraEnv` (e.g. the UNITSYNC_* deploy-identity vars) is merged over
 * process.env for the build so #963's vite.config bakes the correct footer —
 * process.env itself is never mutated. */
export async function buildFrontendApp(
  root: string,
  app: FrontendApp,
  extraEnv: Readonly<Record<string, string>> = {},
  onLine?: (line: string) => void,
): Promise<string> {
  const appDir = resolve(root, app.buildDir);
  const localEnvFiles = readdirSync(appDir).filter((name) => name.startsWith('.env') && name !== '.env.example');
  if (localEnvFiles.length > 0) {
    throw new Error(`Refusing to build ${app.buildDir} with local env file(s): ${localEnvFiles.join(', ')}.`);
  }
  // Install into the worktree's app dir before building — a fresh checkout has
  // no node_modules, so `npm run build` would hit `vite: command not found`.
  await runNpm(['--prefix', app.buildDir, ...installArgsFor(appDir)], root, process.env, onLine);
  const buildEnvironment = { ...buildEnvFor(app.viteEnv), ...extraEnv };
  delete buildEnvironment.GIT_SHA;
  await runNpm(
    ['--prefix', app.buildDir, 'run', 'build'],
    root,
    buildEnvironment,
    onLine,
  );
  return resolve(appDir, app.outputDir);
}

export function frontendLabel(target: FrontendAppKey): string {
  return FRONTEND_LABELS[target];
}

export const runNpmForTest = runNpm;

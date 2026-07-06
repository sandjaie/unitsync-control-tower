/**
 * File: src/build/frontends.ts
 * Purpose: Local frontend build helpers for the UnitSync apps. This installs
 *   deps (npm ci/install — the deploy worktree is a clean checkout with no
 *   node_modules), runs the app-repo build scripts, bakes each app's per-env
 *   VITE_* into the build process env, and reports the output directories. The
 *   deploy itself (S3 sync + CloudFront invalidation) lives in
 *   commands/deploy-frontend.ts.
 * Consumers: commands/build.ts, commands/deploy-frontend.ts.
 * Feature: UnitSync deploy control tower — frontend local builds.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { FrontendApp } from '../config/environments.js';

export type FrontendBuildTarget = 'cac' | 'platform' | 'docs';

interface FrontendTarget {
  readonly label: string;
  /** App dir to install deps into before building (a fresh worktree has none). */
  readonly buildDir: string;
  readonly args: readonly string[];
  readonly outputDir: string;
}

export interface FrontendBuildResult {
  readonly target: FrontendBuildTarget;
  readonly outputDir: string;
}

const TARGETS: Record<FrontendBuildTarget, FrontendTarget> = {
  cac: {
    label: 'CAC',
    buildDir: 'community-admin',
    args: ['--prefix', 'community-admin', 'run', 'build'],
    outputDir: 'community-admin/dist',
  },
  platform: {
    label: 'Platform Admin',
    buildDir: 'platform-admin',
    args: ['--prefix', 'platform-admin', 'run', 'build'],
    outputDir: 'platform-admin/dist',
  },
  docs: {
    label: 'Docs',
    buildDir: 'docs-site',
    args: ['run', 'docs:build'],
    outputDir: 'docs-site/build',
  },
};

function runNpm(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn('npm', [...args], { cwd, stdio: 'inherit', env });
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
  const cleaned: NodeJS.ProcessEnv = {};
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
): Promise<string> {
  const appDir = resolve(root, app.buildDir);
  // Install into the worktree's app dir before building — a fresh checkout has
  // no node_modules, so `npm run build` would hit `vite: command not found`.
  await runNpm(['--prefix', app.buildDir, ...installArgsFor(appDir)], root);
  await runNpm(['--prefix', app.buildDir, 'run', 'build'], root, buildEnvFor(app.viteEnv, { ...process.env, ...extraEnv }));
  return resolve(appDir, app.outputDir);
}

export function frontendLabel(target: FrontendBuildTarget): string {
  return TARGETS[target].label;
}

/** Run each selected frontend's local build script and return output dirs.
 * `extraEnv` (the UNITSYNC_* deploy-identity vars) is merged over process.env
 * for the build so #963's vite.config bakes the correct footer — without it a
 * detached-HEAD `--ref` worktree renders the footer source as 'detached'
 * instead of the selected ref. process.env itself is never mutated. */
export async function buildFrontendTargets(
  root: string,
  targets: readonly FrontendBuildTarget[],
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<FrontendBuildResult[]> {
  const built: FrontendBuildResult[] = [];
  const buildEnv = { ...process.env, ...extraEnv };
  for (const target of targets) {
    const cfg = TARGETS[target];
    // Install deps first — uct builds inside a fresh worktree of the picked ref
    // with no node_modules, so the build script would hit `vite: command not
    // found` (exit 127) without this.
    await runNpm(['--prefix', cfg.buildDir, ...installArgsFor(resolve(root, cfg.buildDir))], root);
    await runNpm(cfg.args, root, buildEnv);
    built.push({ target, outputDir: resolve(root, cfg.outputDir) });
  }
  return built;
}

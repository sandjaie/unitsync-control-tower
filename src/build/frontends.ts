/**
 * File: src/build/frontends.ts
 * Purpose: Local frontend build helpers for the UnitSync apps. This runs the
 *   existing app-repo build scripts, bakes each app's per-env VITE_* into the
 *   build process env, and reports the output directories. The deploy itself
 *   (S3 sync + CloudFront invalidation) lives in commands/deploy-frontend.ts.
 * Consumers: commands/build.ts, commands/deploy-frontend.ts.
 * Feature: UnitSync deploy control tower — frontend local builds.
 */

import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { FrontendApp } from '../config/environments.js';

export type FrontendBuildTarget = 'cac' | 'platform' | 'docs';

interface FrontendTarget {
  readonly label: string;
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
    args: ['--prefix', 'community-admin', 'run', 'build'],
    outputDir: 'community-admin/dist',
  },
  platform: {
    label: 'Platform Admin',
    args: ['--prefix', 'platform-admin', 'run', 'build'],
    outputDir: 'platform-admin/dist',
  },
  docs: {
    label: 'Docs',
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

/** Build one frontend app from `root`, VITE_* baked in; return its output dir. */
export async function buildFrontendApp(root: string, app: FrontendApp): Promise<string> {
  await runNpm(['--prefix', app.buildDir, 'run', 'build'], root, buildEnvFor(app.viteEnv));
  return resolve(root, app.buildDir, app.outputDir);
}

export function frontendLabel(target: FrontendBuildTarget): string {
  return TARGETS[target].label;
}

/** Run each selected frontend's local build script and return output dirs. */
export async function buildFrontendTargets(
  root: string,
  targets: readonly FrontendBuildTarget[],
): Promise<FrontendBuildResult[]> {
  const built: FrontendBuildResult[] = [];
  for (const target of targets) {
    const cfg = TARGETS[target];
    await runNpm(cfg.args, root);
    built.push({ target, outputDir: resolve(root, cfg.outputDir) });
  }
  return built;
}

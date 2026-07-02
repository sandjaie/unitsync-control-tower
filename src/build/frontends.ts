/**
 * File: src/build/frontends.ts
 * Purpose: Local frontend build helpers for the UnitSync apps whose AWS deploy
 *   path is still infra-gated. This runs the existing app-repo build scripts
 *   and reports the output directories without attempting S3/CloudFront deploy.
 * Consumers: commands/build.ts.
 * Feature: UnitSync deploy control tower — frontend local builds.
 */

import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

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

function runNpm(args: readonly string[], cwd: string): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn('npm', [...args], { cwd, stdio: 'inherit' });
    child.on('error', rej);
    child.on('close', (code) =>
      code === 0 ? res() : rej(new Error(`npm ${args.join(' ')} exited ${code}`)),
    );
  });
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

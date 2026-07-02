/**
 * File: src/ui/wizard.ts
 * Purpose: The interactive @clack/prompts flows — the top-level action menu and
 *   the build/deploy target selection. Keeps all the prompt UX in one place so
 *   commands stay pure (they receive resolved choices, not prompts).
 * Consumers: index.ts (interactive mode).
 * Feature: UnitSync deploy control tower — interactive wizard.
 */

import * as p from '@clack/prompts';
import type { BackendImage } from '../build/docker.js';

export type Action = 'build' | 'deploy' | 'status' | 'logs' | 'rollback' | 'doctor' | 'quit';

/** Cancel-aware unwrap: exits cleanly on Ctrl-C. */
function unwrap<T>(value: T | symbol): T {
  if (p.isCancel(value)) {
    p.cancel('Cancelled.');
    process.exit(0);
  }
  return value as T;
}

/** Top-level action menu. */
export async function pickAction(): Promise<Action> {
  return unwrap(
    await p.select({
      message: 'What do you want to do?',
      options: [
        { value: 'deploy', label: 'Deploy', hint: 'build-gated rollout to ECS' },
        { value: 'build', label: 'Build', hint: 'build + push images to ECR' },
        { value: 'status', label: 'Status', hint: 'service / tasks / health' },
        { value: 'logs', label: 'Logs', hint: 'recent CloudWatch backend logs' },
        { value: 'doctor', label: 'Doctor', hint: 'preflight checks' },
        { value: 'rollback', label: 'Rollback', hint: 'revert to previous revision' },
        { value: 'quit', label: 'Quit' },
      ],
    }),
  ) as Action;
}

/** Which images to build. cac/platform/docs are offered but flagged deploy-blocked. */
export async function pickBuildTargets(): Promise<BackendImage[]> {
  const selected = unwrap(
    await p.multiselect({
      message: 'What do you want to build?',
      options: [
        { value: 'backend', label: 'Backend', hint: 'ECS app image' },
        { value: 'flyway', label: 'Flyway migrator', hint: 'DB migration image' },
        { value: 'cac', label: 'CAC (frontend)', hint: 'build only — deploy infra-gated' },
        { value: 'platform', label: 'Platform Admin (frontend)', hint: 'build only — deploy infra-gated' },
        { value: 'docs', label: 'Docs site (frontend)', hint: 'build only — deploy infra-gated' },
      ],
      required: true,
    }),
  ) as (BackendImage | 'cac' | 'platform' | 'docs')[];
  // Backend targets only for the wired build path; frontends are handled/reported separately.
  return selected.filter((t): t is BackendImage => t === 'backend' || t === 'flyway');
}

/** Deploy target selection: backend and/or the migration gate. */
export async function pickDeployPlan(): Promise<{ deployBackend: boolean; runMigrate: boolean }> {
  const targets = unwrap(
    await p.multiselect({
      message: 'What do you want to deploy?',
      options: [
        { value: 'migrate', label: 'Run DB migration (Flyway gate)', hint: 'before rollout' },
        { value: 'backend', label: 'Deploy backend', hint: 'register + roll + smoke' },
      ],
      required: true,
    }),
  ) as string[];
  return { deployBackend: targets.includes('backend'), runMigrate: targets.includes('migrate') };
}

/** Confirm a write action against a live environment. */
export async function confirmDeploy(envLabel: string): Promise<boolean> {
  const go = await p.confirm({
    message: `Deploy to ${envLabel} (live)? This builds, migrates, and rolls the service.`,
    initialValue: false,
  });
  return unwrap(go) as boolean;
}

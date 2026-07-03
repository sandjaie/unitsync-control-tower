/**
 * File: src/ui/wizard.ts
 * Purpose: The interactive @clack/prompts flows — the top-level action menu and
 *   the build/deploy target selection. Keeps all the prompt UX in one place so
 *   commands stay pure (they receive resolved choices, not prompts).
 * Consumers: index.ts (interactive mode).
 * Feature: UnitSync deploy control tower — interactive wizard.
 */

import * as p from '@clack/prompts';
import type { BuildTargetKey } from '../commands/build.js';

export type Action =
  | 'build'
  | 'deploy'
  | 'migrate'
  | 'status'
  | 'logs'
  | 'rollback'
  | 'prune'
  | 'doctor'
  | 'quit';

type DeployTarget = 'migrate' | 'backend';

interface PromptOption<Value extends string> {
  value: Value;
  label: string;
  hint?: string;
}

const ACTION_OPTIONS: PromptOption<Action>[] = [
  { value: 'deploy', label: 'Deploy', hint: 'build-gated rollout to ECS' },
  { value: 'migrate', label: 'Migrate', hint: 'run Flyway gate only' },
  { value: 'build', label: 'Build', hint: 'build + push images to ECR' },
  { value: 'status', label: 'Status', hint: 'service / tasks / health' },
  { value: 'logs', label: 'Logs', hint: 'recent CloudWatch backend logs' },
  { value: 'doctor', label: 'Doctor', hint: 'preflight checks' },
  { value: 'rollback', label: 'Rollback', hint: 'revert to previous revision' },
  { value: 'prune', label: 'Prune', hint: 'deregister old task-def revisions' },
  { value: 'quit', label: 'Quit' },
];

const BUILD_TARGET_OPTIONS: PromptOption<BuildTargetKey>[] = [
  { value: 'backend', label: 'Backend', hint: 'ECS app image' },
  { value: 'flyway', label: 'Flyway migrator', hint: 'DB migration image' },
  { value: 'cac', label: 'CAC (frontend)', hint: 'build only - deploy infra-gated' },
  { value: 'platform', label: 'Platform Admin (frontend)', hint: 'build only - deploy infra-gated' },
  { value: 'docs', label: 'Docs site (frontend)', hint: 'build only - deploy infra-gated' },
];

const DEPLOY_TARGET_OPTIONS: PromptOption<DeployTarget>[] = [
  { value: 'migrate', label: 'Run DB migration (Flyway gate)', hint: 'before rollout' },
  { value: 'backend', label: 'Deploy backend', hint: 'register + roll + smoke' },
];

/** Cancel-aware unwrap: exits cleanly on Ctrl-C. */
function unwrap<T>(value: T | symbol): T {
  if (p.isCancel(value)) {
    p.cancel('Cancelled.');
    process.exit(0);
  }
  return value;
}

/** Top-level action menu. */
export async function pickAction(): Promise<Action> {
  return unwrap(
    await p.select<PromptOption<Action>[], Action>({
      message: 'What do you want to do?',
      options: ACTION_OPTIONS,
    }),
  );
}

/** Which backend images or local frontend artifacts to build. */
export async function pickBuildTargets(): Promise<BuildTargetKey[]> {
  const selected = unwrap(
    await p.multiselect<PromptOption<BuildTargetKey>[], BuildTargetKey>({
      message: 'What do you want to build?',
      options: BUILD_TARGET_OPTIONS,
      required: true,
    }),
  );
  return selected;
}

/** Deploy target selection: backend and/or the migration gate. */
export async function pickDeployPlan(): Promise<{ deployBackend: boolean; runMigrate: boolean }> {
  const targets = unwrap(
    await p.multiselect<PromptOption<DeployTarget>[], DeployTarget>({
      message: 'What do you want to deploy?',
      options: DEPLOY_TARGET_OPTIONS,
      required: true,
    }),
  );
  return { deployBackend: targets.includes('backend'), runMigrate: targets.includes('migrate') };
}

/** Confirm a write action against a live environment. Shows the resolved app
 * repo path — what gets BUILT is whatever this points at, so the operator must
 * see it before approving. */
export async function confirmDeploy(
  envLabel: string,
  plan: { deployBackend: boolean; runMigrate: boolean },
  repoPath: string,
): Promise<boolean> {
  const actions = [
    ...(plan.runMigrate ? ['run Flyway migrations'] : []),
    ...(plan.deployBackend ? ['roll the backend service'] : []),
  ].join(' and ');
  const go = await p.confirm({
    message: `Deploy to ${envLabel} (live)? This will build ${repoPath}, ${actions}.`,
    initialValue: false,
  });
  return unwrap(go);
}

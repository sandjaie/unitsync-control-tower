/**
 * File: src/ui/wizard.ts
 * Purpose: The interactive @clack/prompts flows — the top-level action menu and
 *   the build/deploy target selection. Keeps all the prompt UX in one place so
 *   commands stay pure (they receive resolved choices, not prompts).
 * Consumers: index.ts (interactive mode), commands/status.ts (FRONTEND_KEYS),
 *   ui/shell/MenuScreen.tsx, ui/shell/SourceRefScreen.tsx,
 *   ui/shell/DeployPlanScreen.tsx, ui/shell/BuildTargetsScreen.tsx,
 *   ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — interactive wizard.
 */

import * as p from '@clack/prompts';
import type { BuildTargetKey } from '../commands/build.js';
import type { RefCatalog, SourceRefRequest } from '../build/source-ref.js';
import type { EnvConfig, FrontendAppKey } from '../config/environments.js';
import { frontendApp } from '../config/environments.js';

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

export type DeployTarget = 'migrate' | 'backend' | 'cac' | 'platform' | 'docs';

export interface PromptOption<Value extends string> {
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

export const BUILD_TARGET_OPTIONS: PromptOption<BuildTargetKey>[] = [
  { value: 'backend', label: 'Backend', hint: 'ECS app image' },
  { value: 'flyway', label: 'Flyway migrator', hint: 'DB migration image' },
  { value: 'cac', label: 'CAC (frontend)', hint: 'local artifact build' },
  { value: 'platform', label: 'Platform Admin (frontend)', hint: 'local artifact build' },
  { value: 'docs', label: 'Docs site (frontend)', hint: 'local artifact build' },
];

export const DEPLOY_TARGET_OPTIONS: PromptOption<DeployTarget>[] = [
  { value: 'migrate', label: 'Run DB migration (Flyway gate)', hint: 'before rollout' },
  { value: 'backend', label: 'Deploy backend', hint: 'register + roll + smoke' },
  { value: 'cac', label: 'CAC (frontend)', hint: 'build → S3 → CloudFront' },
  { value: 'platform', label: 'Platform Admin (frontend)', hint: 'build → S3 → CloudFront' },
  { value: 'docs', label: 'Docs site (frontend)', hint: 'not provisioned yet' },
];

export const FRONTEND_KEYS: readonly FrontendAppKey[] = ['cac', 'platform', 'docs'];

/** Pure: map ticked deploy rows to a plan (split out for unit tests). */
export function toDeployPlan(targets: readonly DeployTarget[]): {
  deployBackend: boolean;
  runMigrate: boolean;
  frontends: FrontendAppKey[];
} {
  return {
    deployBackend: targets.includes('backend'),
    runMigrate: targets.includes('migrate'),
    frontends: FRONTEND_KEYS.filter((k) => (targets as readonly string[]).includes(k)),
  };
}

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

/** Deploy target selection: backend, the migration gate, and/or frontends. */
export async function pickDeployPlan(): Promise<{
  deployBackend: boolean;
  runMigrate: boolean;
  frontends: FrontendAppKey[];
}> {
  const targets = unwrap(
    await p.multiselect<PromptOption<DeployTarget>[], DeployTarget>({
      message: 'What do you want to deploy?',
      options: DEPLOY_TARGET_OPTIONS,
      required: true,
    }),
  );
  return toDeployPlan(targets);
}

/** Confirm a write action against a live environment. Shows the resolved app
 * repo path — what gets BUILT is whatever this points at, so the operator must
 * see it before approving. */
export async function confirmDeploy(
  env: EnvConfig,
  plan: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] },
  repoPath: string,
): Promise<boolean> {
  const actions = [
    ...(plan.runMigrate ? ['run Flyway migrations'] : []),
    ...(plan.deployBackend ? ['roll the backend service'] : []),
    ...plan.frontends.map((key) => {
      const app = frontendApp(env, key);
      return app
        ? `deploy ${key} (${app.buildDir} → ${app.bucket} → ${app.distributionId})`
        : `deploy ${key} (not provisioned)`;
    }),
  ].join(' and ');
  const go = await p.confirm({
    message: `Deploy to ${env.label} (live)? This will build ${repoPath}, ${actions}.`,
    initialValue: false,
  });
  return unwrap(go);
}

/** The non-prompt part of a source-ref pick: everything the prompt option
 * resolves to, minus 'custom' (which needs a follow-up free-text value the
 * option itself can't carry). */
export type SourceRefPickValue =
  | { readonly kind: 'develop' }
  | { readonly kind: 'develop-commit'; readonly sha: string }
  | { readonly kind: 'release'; readonly tag: string }
  | { readonly kind: 'branch'; readonly name: string }
  | { readonly kind: 'custom' }
  | { readonly kind: 'local' };

/**
 * Pure: builds the source-ref picker's option list and the key->value map
 * `pickSourceRef` prompts over. Split out from the prompt call so the
 * option-building logic (tip-vs-rest split, group ordering, "latest" hint,
 * key assignment) is directly unit-testable without touching
 * @clack/prompts at all — its exports aren't mockable in this repo's ESM
 * setup (Node's `mock.method` requires a configurable property descriptor,
 * which @clack/prompts' compiled exports don't have).
 */
export function buildSourceRefOptions(
  catalog: RefCatalog,
  latestRelease: string | null,
  localPath: string,
): { options: PromptOption<string>[]; byValue: Map<string, SourceRefPickValue> } {
  const options: PromptOption<string>[] = [];
  const byValue = new Map<string, SourceRefPickValue>();
  let n = 0;
  const add = (value: SourceRefPickValue, label: string, hint: string) => {
    const key = `opt-${n++}`;
    byValue.set(key, value);
    options.push({ value: key, label, hint });
  };

  const [tip, ...rest] = catalog.developCommits;
  if (tip) add({ kind: 'develop' }, 'develop (tip)', `${tip.sha.slice(0, 7)} "${tip.subject}" (${tip.relativeDate})`);
  for (const commit of rest) {
    add(
      { kind: 'develop-commit', sha: commit.sha },
      'develop',
      `${commit.sha.slice(0, 7)} "${commit.subject}" (${commit.relativeDate})`,
    );
  }
  for (const tag of catalog.releaseTags) {
    add({ kind: 'release', tag }, tag, tag === latestRelease ? 'release · latest' : 'release');
  }
  for (const branch of catalog.branches) {
    add({ kind: 'branch', name: branch }, branch, 'branch');
  }
  add({ kind: 'custom' }, 'custom — type a tag, branch, or commit', 'other');
  add({ kind: 'local' }, `local working copy (${localPath}, as-is)`, 'no fetch');

  return { options, byValue };
}

/** Build/deploy source-ref selection: the FIRST prompt in both flows.
 * Options are visually grouped via each entry's hint (develop / release /
 * branch / other) since @clack/prompts' `select` has no section dividers. */
export async function pickSourceRef(
  catalog: RefCatalog,
  latestRelease: string | null,
  localPath: string,
): Promise<SourceRefRequest> {
  const { options, byValue } = buildSourceRefOptions(catalog, latestRelease, localPath);

  const chosenKey = unwrap(
    await p.select<PromptOption<string>[], string>({
      message: 'Build unitsync-core from:',
      options,
    }),
  );
  const chosen = byValue.get(chosenKey);
  if (!chosen) throw new Error(`internal: unmapped source-ref option '${chosenKey}'`);

  if (chosen.kind === 'custom') {
    const value = unwrap(
      await p.text({
        message: 'Enter a tag, branch, or commit sha:',
        validate: (v) => (v.trim() === '' ? 'Required' : undefined),
      }),
    );
    return { kind: 'custom', value: value.trim() };
  }
  if (chosen.kind === 'local') return { kind: 'local', path: localPath };
  return chosen;
}

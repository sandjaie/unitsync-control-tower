/**
 * File: cli/src/ui/shell/dispatch-resolved-action.ts
 * Purpose: Dispatch resolved shell actions after the Ink selection app unmounts.
 * Consumers: cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import * as p from '@clack/prompts';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import { DEFAULT_PRUNE_KEEP } from '../../../../backend/src/commands/deploy.js';
import {
  resolveEnv,
  type EnvConfig,
  type EnvKey,
  type FrontendAppKey,
} from '../../../../backend/src/config/environments.js';
import type { ParsedArgs } from '../../cli/args.js';
import { runDoctor } from '../../commands/doctor.js';
import { showLogs } from '../../commands/logs.js';
import { pruneTaskDefinitionsInteractive } from '../../commands/prune.js';
import { rollbackBackendInteractive, rollbackFrontendInteractive } from '../../commands/rollback.js';
import { runDashboard } from '../dashboard/Dashboard.js';
import { runBuild } from './run-build-leaf.js';
import { runDeployFromArtifact } from './run-deploy-from-artifact.js';
import { runDeployOrMigrate } from './run-deploy-or-migrate.js';
import type { ResolvedAction, SelectionSeed } from './selection-types.js';

interface DispatchContext {
  readonly clients: AwsClients;
  readonly env: EnvConfig;
  readonly opts: ParsedArgs;
}

interface DispatchOutcome {
  readonly running: boolean;
  readonly seed?: SelectionSeed;
}

type ActionHandler<K extends ResolvedAction['kind']> = (
  context: DispatchContext,
  action: ResolvedAction & { readonly kind: K },
) => Promise<DispatchOutcome>;

type ActionHandlers = {
  readonly [K in ResolvedAction['kind']]: ActionHandler<K>;
};

const ACTION_HANDLERS: ActionHandlers = {
  quit: () => Promise.resolve({ running: false }),
  status: async ({ clients, env }) => {
    await runDashboard(clients, env);
    return keepRunning();
  },
  logs: async ({ clients, env, opts }) => {
    await showLogs(clients, env, opts.sinceMinutes ?? 10);
    return keepRunning();
  },
  doctor: async ({ clients, env, opts }) => {
    await runDoctor(clients, env, opts.json);
    return keepRunning();
  },
  rollback: async ({ clients, env }) => {
    await rollbackBackendInteractive(clients, env);
    return keepRunning();
  },
  prune: async ({ clients, env, opts }) => {
    await pruneTaskDefinitionsInteractive(clients, env, opts.keep ?? DEFAULT_PRUNE_KEEP);
    return keepRunning();
  },
  build: async ({ clients }, action) => {
    await runBuild(clients, action.sourceRef, action.targets, action.envKey);
    return keepRunning();
  },
  deploy: deployOrMigrateAction,
  migrate: deployOrMigrateAction,
  deployArtifact: deployArtifactAction,
  rollbackFrontend: async ({ clients }, action) => {
    await rollbackFrontendInteractive(clients, resolveEnv(action.envKey), action.app);
    return keepRunning();
  },
};

/** Run one resolved action and report whether the shell should re-enter selection. */
export async function dispatchResolvedAction(
  context: DispatchContext,
  action: ResolvedAction,
): Promise<DispatchOutcome> {
  try {
    const handler = ACTION_HANDLERS[action.kind] as (
      context: DispatchContext,
      action: ResolvedAction,
    ) => Promise<DispatchOutcome>;
    return await handler(context, action);
  } catch (err) {
    p.log.error(err instanceof Error ? err.message : String(err));
    return keepRunning();
  }
}

async function deployOrMigrateAction(
  { clients, env, opts }: DispatchContext,
  action: ResolvedAction & { readonly kind: 'deploy' | 'migrate' },
): Promise<DispatchOutcome> {
  const outcome = await runDeployOrMigrate(clients, env, action.sourceRef, action.plan, opts);
  return keepRunning(seedForEmptyArtifact(outcome.emptyArtifactApp, env.key));
}

async function deployArtifactAction(
  { clients }: DispatchContext,
  action: ResolvedAction & { readonly kind: 'deployArtifact' },
): Promise<DispatchOutcome> {
  const outcome = await runDeployFromArtifact(clients, resolveEnv(action.envKey), action.app);
  return keepRunning(outcome === 'empty' ? seedForEmptyArtifact(action.app, action.envKey) : undefined);
}

function keepRunning(seed?: SelectionSeed): DispatchOutcome {
  return { running: true, ...(seed ? { seed } : {}) };
}

/** Seed the empty-artifact hand-off screen for the next selection round. */
export function seedForEmptyArtifact(
  app: FrontendAppKey | undefined,
  envKey: EnvKey,
): SelectionSeed | undefined {
  if (!app) return undefined;
  return {
    screen: { kind: 'emptyArtifact' },
    flow: { artifactApp: app, envKey },
  };
}

/**
 * File: cli/src/ui/shell/selection-helpers.ts
 * Purpose: Pure helpers for environment rows, deploy confirmation copy, and
 *   screen-stack reduction used by the unified shell selection flow.
 * Consumers: cli/src/ui/shell/SelectionScreenRouter.tsx, cli/src/ui/shell/selection-flow-handlers.ts, cli/src/ui/shell/use-selection-effects.ts, cli/src/ui/shell/use-selection-flow.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import { ENVIRONMENTS, frontendApp, type EnvConfig } from '../../../../backend/src/config/environments.js';
import type { FlowState } from './selection-types.js';
import {
  pushScreen,
  popScreen,
  replaceTop,
  type Screen,
  type ScreenStack,
} from './screen-stack.js';
import { ENV_KEYS } from './selection-constants.js';

export function envRows(current: EnvConfig): { key: string; label: string; hint: string; enabled: boolean }[] {
  return ENV_KEYS.map((key) => {
    const cfg = ENVIRONMENTS[key];
    return {
      key,
      label: cfg?.label ?? key,
      hint: cfg ? (key === current.key ? 'current' : 'available') : 'not stood up yet',
      enabled: Boolean(cfg),
    };
  });
}

export function deployPlanSummary(env: EnvConfig, plan: FlowState['plan'], repoPath: string): string[] {
  if (!plan) return [];
  const buildsSomething = plan.deployBackend || plan.runMigrate;
  const actions = [
    ...(plan.runMigrate ? ['run Flyway migrations'] : []),
    ...(plan.deployBackend ? ['roll the backend service'] : []),
    ...plan.frontends.map((key) => {
      const app = frontendApp(env, key);
      return app
        ? `deploy ${key} from an existing artifact (→ ${app.bucket} → ${app.distributionId})`
        : `deploy ${key} (not provisioned)`;
    }),
  ];
  return [
    `Deploy to ${env.label} (live)?`,
    buildsSomething ? `This will build ${repoPath}, and:` : 'This will:',
    ...actions.map((a) => `  ${a}`),
  ];
}

export type StackAction =
  | { readonly kind: 'push'; readonly screen: Screen }
  | { readonly kind: 'pop' }
  | { readonly kind: 'replace'; readonly screen: Screen };

export function reduceStack(s: ScreenStack, a: StackAction): ScreenStack {
  switch (a.kind) {
    case 'push':
      return pushScreen(s, a.screen);
    case 'pop':
      return popScreen(s);
    case 'replace':
      return replaceTop(s, a.screen);
  }
}

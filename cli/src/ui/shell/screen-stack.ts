/**
 * File: cli/src/ui/shell/screen-stack.ts
 * Purpose: Pure screen-stack model for the unified interactive shell. One
 *   navigation contract: push to go forward, pop (Esc/←) to go back, never
 *   below the root menu. Kept pure so the whole nav model is node:test-covered
 *   without rendering Ink.
 * Consumers: cli/src/ui/shell/Shell.tsx, cli/src/ui/shell/selection-constants.ts, cli/src/ui/shell/selection-helpers.ts, cli/src/ui/shell/selection-types.ts, cli/src/ui/shell/use-selection-effects.ts, cli/src/ui/shell/use-selection-flow.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

export type Screen =
  | { readonly kind: 'menu' }
  | { readonly kind: 'sourceRef'; readonly next: 'build' | 'deploy' }
  | { readonly kind: 'buildTargets' }
  | { readonly kind: 'env' }
  | { readonly kind: 'deployPlan' }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'textInput'; readonly prompt: string }
  | { readonly kind: 'confirmQuit' }
  | { readonly kind: 'artifactApp' }
  | { readonly kind: 'rollbackKind' }
  | { readonly kind: 'emptyArtifact' };

export interface ScreenStack {
  readonly frames: readonly Screen[];
}

export const ROOT: ScreenStack = { frames: [{ kind: 'menu' }] };

const CRUMB: Record<Screen['kind'], string> = {
  menu: 'Menu',
  sourceRef: 'Source',
  buildTargets: 'Build',
  env: 'Environment',
  deployPlan: 'Deploy',
  confirm: 'Confirm',
  textInput: 'Custom ref',
  confirmQuit: 'Quit?',
  artifactApp: 'App',
  rollbackKind: 'Rollback',
  emptyArtifact: 'No artifact',
};

export function topScreen(s: ScreenStack): Screen {
  return s.frames[s.frames.length - 1] as Screen;
}

export function atRoot(s: ScreenStack): boolean {
  return s.frames.length <= 1;
}

export function pushScreen(s: ScreenStack, screen: Screen): ScreenStack {
  return { frames: [...s.frames, screen] };
}

export function popScreen(s: ScreenStack): ScreenStack {
  if (atRoot(s)) return s;
  return { frames: s.frames.slice(0, -1) };
}

export function replaceTop(s: ScreenStack, screen: Screen): ScreenStack {
  return { frames: [...s.frames.slice(0, -1), screen] };
}

export function breadcrumb(s: ScreenStack): readonly string[] {
  return s.frames.map((f) => CRUMB[f.kind]);
}

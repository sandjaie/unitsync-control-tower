/**
 * File: cli/src/ui/shell/Shell.tsx
 * Purpose: The screen-stack selection loop that ties the unified nav shell
 *   together. Renders ONLY the selection screens under one Ink `render()`;
 *   action leaves unmount that selection app, run their existing terminal/Ink
 *   views, then return to the selection app. Two Ink render() roots cannot
 *   coexist and two useInput hooks both fire on the same key, so the heavy
 *   views are never nested inside this one.
 * Consumers: cli/src/index.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { render } from 'ink';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../../backend/src/config/environments.js';
import { configureAudit } from '../../../../backend/src/audit.js';
import type { ParsedArgs } from '../../cli/args.js';
import { Frame } from './Frame.js';
import { SelectionScreenRouter } from './SelectionScreenRouter.js';
import { dispatchResolvedAction } from './dispatch-resolved-action.js';
import { HINTS } from './selection-constants.js';
import { breadcrumb } from './screen-stack.js';
import type { ResolvedAction, SelectionSeed } from './selection-types.js';
import { useSelectionFlow } from './use-selection-flow.js';

/** One Ink render() of the selection screens; resolves + unmounts when the
 * flow reaches an action leaf or confirmQuit affirms. Takes no AwsClients —
 * the selection screens never touch AWS directly, only env label/region. */
function runSelection(env: EnvConfig, repo: string | undefined, seed?: SelectionSeed): Promise<ResolvedAction> {
  return new Promise((resolve) => {
    const app = render(
      <SelectionApp
        env={env}
        repo={repo}
        {...(seed ? { seed } : {})}
        onResolve={(action) => {
          resolve(action);
          app.unmount();
        }}
      />,
    );
  });
}

function SelectionApp({
  env,
  repo,
  seed,
  onResolve,
}: {
  readonly env: EnvConfig;
  readonly repo: string | undefined;
  readonly seed?: SelectionSeed;
  readonly onResolve: (action: ResolvedAction) => void;
}): React.ReactElement {
  const selection = useSelectionFlow({
    repo,
    ...(seed ? { seed } : {}),
    onResolve,
  });
  const crumbs = breadcrumb(selection.stack);
  const hints = HINTS[selection.top.kind];

  return (
    <Frame envLabel={env.label} region={env.region} crumbs={crumbs} hints={hints}>
      <SelectionScreenRouter env={env} selection={selection} onResolve={onResolve} />
    </Frame>
  );
}

/** The interactive session loop: mount the selection screens, resolve to an
 * action, unmount, run the EXISTING run* mount verbatim, remount. */
export async function runShell(
  clients: AwsClients,
  env: EnvConfig,
  deps: { repo?: string; opts: ParsedArgs },
): Promise<void> {
  configureAudit({ echo: deps.opts.ci });
  let running = true;
  // Set by the deployArtifact leaf when the picked app/env has no artifact —
  // consumed by the NEXT runSelection call so the empty-artifact screen (and
  // its "Go to Build" hand-off) opens straight away instead of at the menu.
  let seed: SelectionSeed | undefined;
  while (running) {
    const action = await runSelection(env, deps.repo, seed);
    const outcome = await dispatchResolvedAction({ clients, env, opts: deps.opts }, action);
    running = outcome.running;
    seed = outcome.seed;
  }
}

/**
 * File: cli/src/ui/deploy-view/run.ts
 * Purpose: Mount the live Ink deploy view and drive it from the deploy's own
 *   reporter events. Runs the provided deploy closure with an
 *   inkDeployReporter that folds events into DeployViewState (re-rendering
 *   the panel), and resolves with the real DeployResult when the deploy
 *   finishes — or, if Esc is pressed while the deploy is still in flight,
 *   resolves { detached: true, deploy } and leaves the deploy promise
 *   running (index.ts still awaits it for the audit record). Ctrl+C is the
 *   OS interrupt; nothing here can stop the ECS rollout.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/run-deploy-or-migrate.ts
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import React from 'react';
import { render } from 'ink';
import type { DeployResult } from '../../../../backend/src/commands/deploy.js';
import type { DeployReporter, DeployEvent } from './reporter.js';
import { reduceDeployEvent, INITIAL_DEPLOY_STATE, type DeployViewState } from './deploy-state.js';
import { DeployView } from './DeployView.js';

export type DeployViewOutcome =
  | { readonly detached: false; readonly result: DeployResult }
  | { readonly detached: true; readonly deploy: Promise<DeployResult> };

export async function runDeployView(
  envLabel: string,
  deploy: (reporter: DeployReporter) => Promise<DeployResult>,
): Promise<DeployViewOutcome> {
  let state: DeployViewState = INITIAL_DEPLOY_STATE;
  let rerender: (s: DeployViewState) => void = () => {};
  let detached = false;

  const reporter: DeployReporter = {
    stageStart: (stage, label) => push({ t: 'start', stage, label }),
    stageProgress: (stage, detail) => push({ t: 'progress', stage, detail }),
    stageDetail: (stage, lines) => push({ t: 'detail', stage, lines }),
    stageDone: (stage, summary) => push({ t: 'done', stage, summary }),
    stageFailed: (stage, message) => push({ t: 'failed', stage, message }),
    note: (kind, lines) => push({ t: 'note', kind, lines }),
    stageLog: (stage, line) => push({ t: 'log', stage, line }),
  };
  function push(event: DeployEvent): void {
    state = reduceDeployEvent(state, event);
    rerender(state);
  }

  const deployPromise = deploy(reporter);

  const app = render(
    React.createElement(Harness, {
      envLabel,
      bind: (fn: (s: DeployViewState) => void) => {
        rerender = fn;
      },
      onBack: () => {
        detached = true;
        app.unmount();
      },
      initial: state,
    }),
    { exitOnCtrlC: true },
  );

  let outcome: { kind: 'result'; r: DeployResult } | { kind: 'unmounted' };
  try {
    outcome = await Promise.race([
      deployPromise.then((r) => ({ kind: 'result' as const, r })),
      waitUntilUnmounted(app).then(() => ({ kind: 'unmounted' as const })),
    ]);
  } catch (e) {
    // The deploy THREW (build failure, in-flight refusal, register throw after
    // migration, …) rather than returning a structured DeployResult. The Ink
    // app is still mounted — tear it down before the error propagates, or it
    // corrupts the menu (Codex review). Then re-throw so the caller's outer
    // catch records the audit + surfaces the error, exactly as the clack path.
    if (!detached) app.unmount();
    await waitUntilUnmounted(app);
    throw e;
  }

  if (outcome.kind === 'result') {
    // Deploy finished; leave the final frame briefly, then unmount.
    rerender(state);
    if (!detached) app.unmount();
    await waitUntilUnmounted(app);
    return { detached: false, result: outcome.r };
  }
  // Esc unmounted us while the deploy is still running.
  return { detached: true, deploy: deployPromise };
}

function waitUntilUnmounted(app: ReturnType<typeof render>): Promise<void> {
  // ink@7's waitUntilExit() resolves Promise<unknown>; normalize to void so
  // the Promise.race arms and the caller stay cleanly typed.
  return app.waitUntilExit().then(() => {});
}

// Small stateful wrapper so the reporter's push() can trigger re-render.
function Harness({
  envLabel,
  bind,
  onBack,
  initial,
}: {
  envLabel: string;
  bind: (fn: (s: DeployViewState) => void) => void;
  onBack: () => void;
  initial: DeployViewState;
}): React.ReactElement {
  const [s, setS] = React.useState(initial);
  React.useEffect(() => {
    bind(setS);
  }, [bind]);
  return React.createElement(DeployView, { state: s, envLabel, onBack });
}

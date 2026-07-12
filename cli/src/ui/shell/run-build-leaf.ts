/**
 * File: cli/src/ui/shell/run-build-leaf.ts
 * Purpose: Build action leaf for the interactive shell, preserving the same
 *   source-ref, target, env, and visible reporter behavior as the former inline
 *   Shell.tsx implementation.
 * Consumers: cli/src/ui/shell/dispatch-resolved-action.ts
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import { buildTargetsForSelection, frontendDeployBlockedReason, type BuildTargetKey } from '../../../../backend/src/commands/build.js';
import { resolveEnv, type EnvKey } from '../../../../backend/src/config/environments.js';
import type { SourceRef } from '../../../../backend/src/build/source-ref.js';
import { clackReporter } from '../deploy-view/reporter.js';

/** The build leaf — mirrors index.ts's runAction 'build' case verbatim. Takes
 * the envKey chosen on the (now build-routed) env screen and resolves it so
 * the produced artifact is keyed by the chosen env (Steps 0–2: staging is the
 * only env stood up, so resolveEnv returns the same config the shell already
 * runs under — but future envs thread correctly from here). */
export async function runBuild(
  clients: AwsClients,
  sourceRef: SourceRef,
  targets: BuildTargetKey[],
  envKey: EnvKey,
): Promise<void> {
  if (targets.length === 0) {
    p.log.info('No build targets selected.');
    return;
  }
  const buildEnv = resolveEnv(envKey);
  // clackReporter (not the silent default) so docker/npm output stays visible:
  // its stageLog writes each line to stdout. The build leaf runs after the
  // selection Ink app has unmounted, so plain clack output is correct here.
  const built = await buildTargetsForSelection(clients, buildEnv, targets, sourceRef, envKey, clackReporter());
  if (built.images.length > 0) {
    p.log.success(
      `Built + pushed: ${built.images.map((b) => `${b.target}@${b.digest.slice(0, 15)}…`).join(', ')}`,
    );
  }
  if (built.frontends.length > 0) {
    p.log.success(
      `Built local frontend artifact(s): ${built.frontends.map((b) => `${b.target} → ${b.outputDir}`).join(', ')}`,
    );
    if (!buildEnv.frontends.deployEnabled) p.log.info(frontendDeployBlockedReason(buildEnv));
  }
}

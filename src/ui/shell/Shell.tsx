/**
 * File: src/ui/shell/Shell.tsx
 * Purpose: The screen-stack selection loop that ties the unified nav shell
 *   together. Renders ONLY the selection screens (menu / sourceRef / env /
 *   deployPlan / buildTargets / confirm / textInput / confirmQuit /
 *   artifactApp / rollbackKind / emptyArtifact) under one Ink `render()`,
 *   sharing one `ScreenStack`. When the flow resolves to an
 *   action (deploy/migrate/build/status/logs/doctor/rollback/prune), the
 *   Shell unmounts its Ink app, awaits the EXISTING `run*` mount verbatim
 *   (`runDashboard`, `showLogs`, `runDoctor`, `rollbackBackendInteractive`,
 *   `pruneTaskDefinitionsInteractive`, `runDeployView`), then re-mounts the
 *   selection app back at the menu. Two Ink render() roots cannot coexist and
 *   two useInput hooks both fire on the same key — so the heavy views are
 *   never nested inside this one; they get their own mount/unmount cycle.
 *   The deploy/migrate/build leaf mirrors (does not alter) the gated backend
 *   sequence in index.ts's runAction: build → (migration safety gate) →
 *   deployBackend/migrateOnly via runDeployView. Frontends diverge from command
 *   mode on purpose: any app ticked on the deploy plan deploys via the artifact
 *   path (deployFrontendFromArtifact, same picker as the standalone "Deploy
 *   frontend from artifact" menu action) instead of a rebuild — interactive
 *   deploy never builds inline; no artifact yet hands off to Go-to-Build.
 * Consumers: index.ts.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { render } from 'ink';
import * as p from '@clack/prompts';
import {
  ROOT, pushScreen, popScreen, replaceTop, topScreen, breadcrumb,
  type ScreenStack, type Screen,
} from './screen-stack.js';
import { Frame } from './Frame.js';
import { MenuScreen } from './MenuScreen.js';
import { SourceRefScreen } from './SourceRefScreen.js';
import { LoadingScreen } from './LoadingScreen.js';
import { EnvScreen } from './EnvScreen.js';
import { DeployPlanScreen } from './DeployPlanScreen.js';
import { BuildTargetsScreen } from './BuildTargetsScreen.js';
import { ConfirmScreen } from './ConfirmScreen.js';
import { TextInputScreen } from './TextInputScreen.js';
import { ConfirmQuitScreen } from './ConfirmQuitScreen.js';
import { HINT, type KeyHint } from '../help-bar.js';
import type { Action, SourceRefPickValue } from '../wizard.js';
import { ListPicker } from '../list-picker/ListPicker.js';
import type { PickerRow } from '../list-picker/list-picker-state.js';
import { runListPicker } from '../list-picker/run.js';
import { listArtifacts, artifactPickerRows } from '../../aws/artifacts.js';
import { deployFrontendFromArtifact } from '../../commands/deploy-frontend.js';
import { frontendApp } from '../../config/environments.js';
import type { AwsClients } from '../../aws/clients.js';
import { ENVIRONMENTS, resolveEnv, type EnvConfig, type EnvKey, type FrontendAppKey } from '../../config/environments.js';
import type { ParsedArgs } from '../../cli/args.js';
import type { BuildTargetKey } from '../../commands/build.js';
import { buildTargetsForSelection, frontendDeployBlockedReason } from '../../commands/build.js';
import { DEFAULT_PRUNE_KEEP } from '../../commands/deploy.js';
import {
  makeRunDeploy,
  renderDeployResult,
  frontendsSafeToRun,
  type DeployPlan,
} from '../../commands/deploy-orchestration.js';
import { clackReporter } from '../deploy-view/reporter.js';
import { runDeployView } from '../deploy-view/run.js';
import { repoRoot } from '../../build/docker.js';
import {
  resolveSourceRef, materializeSourceRef, listRefs, latestReleaseTag,
  ensureManagedClone, managedClonePath,
  type SourceRef, type SourceRefRequest, type RefCatalog,
} from '../../build/source-ref.js';
import { configureAudit } from '../../audit.js';
import { showLogs } from '../../commands/logs.js';
import { runDoctor } from '../../commands/doctor.js';
import { rollbackBackendInteractive, rollbackFrontendInteractive } from '../../commands/rollback.js';
import { pruneTaskDefinitionsInteractive } from '../../commands/prune.js';
import { confirmMigrationSafety } from '../../commands/migration-safety.js';
import { runDashboard } from '../dashboard/Dashboard.js';

/** What a completed selection flow hands back to the runShell loop. */
type ResolvedAction =
  | { readonly kind: 'quit' }
  | { readonly kind: 'status' | 'logs' | 'doctor' | 'rollback' | 'prune' }
  | {
      readonly kind: 'build';
      readonly sourceRef: SourceRef;
      readonly targets: BuildTargetKey[];
      readonly envKey: EnvKey;
    }
  | {
      readonly kind: 'deploy' | 'migrate';
      readonly sourceRef: SourceRef;
      readonly plan: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] };
    }
  | {
      readonly kind: 'deployArtifact' | 'rollbackFrontend';
      readonly app: FrontendAppKey;
      readonly envKey: EnvKey;
    };

/** In-flight selection data threaded across screen pushes (the sourceRef
 * chosen so far, which leaf it feeds, and the deploy plan once gathered). */
interface FlowState {
  readonly sourceRef?: SourceRef;
  readonly next?: 'build' | 'deploy' | 'migrate' | 'deployArtifact' | 'rollbackFrontend';
  readonly envKey?: EnvKey;
  readonly plan?: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] };
  readonly artifactApp?: FrontendAppKey;
}

/** The app choices offered by the deploy-from-artifact flow (cac/platform —
 * the only apps in FrontendAppKey, per the artifact-split plan). */
const ARTIFACT_APP_ROWS: PickerRow[] = [
  { id: 'cac', label: 'CAC', badges: [], selectable: true, selected: true },
  { id: 'platform', label: 'Platform Admin', badges: [], selectable: true, selected: false },
];

/** Rollback's first choice: backend task-def revision vs a frontend artifact. */
const ROLLBACK_KIND_ROWS: PickerRow[] = [
  { id: 'backend', label: 'Backend', badges: ['ECS task-def revision'], selectable: true, selected: true },
  { id: 'frontend', label: 'Frontend', badges: ['older deployed artifact'], selectable: true, selected: false },
];

/** The empty-artifact hand-off's two choices — deploy never builds inline,
 * so the only ways forward are into the Build flow or back to the menu. */
const EMPTY_ARTIFACT_ROWS: PickerRow[] = [
  { id: 'build', label: 'Go to Build', badges: [], selectable: true, selected: true },
  { id: 'cancel', label: 'Cancel', badges: [], selectable: true, selected: false },
];

const ENV_KEYS: readonly EnvKey[] = ['staging', 'production'];

function envRows(current: EnvConfig): { key: string; label: string; hint: string; enabled: boolean }[] {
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

function deployPlanSummary(env: EnvConfig, plan: FlowState['plan'], repoPath: string): string[] {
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

/** Lets a caller outside Ink (runShell, once it already knows an artifact
 * picker came back empty) start the next runSelection round somewhere other
 * than the root menu — e.g. straight into the empty-artifact hand-off screen
 * with the app+env already known. */
interface SelectionSeed {
  readonly screen: Screen;
  readonly flow: FlowState;
}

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

type StackAction =
  | { readonly kind: 'push'; readonly screen: Screen }
  | { readonly kind: 'pop' }
  | { readonly kind: 'replace'; readonly screen: Screen };

function reduceStack(s: ScreenStack, a: StackAction): ScreenStack {
  switch (a.kind) {
    case 'push':
      return pushScreen(s, a.screen);
    case 'pop':
      return popScreen(s);
    case 'replace':
      return replaceTop(s, a.screen);
  }
}

const HINTS: Record<Screen['kind'], readonly KeyHint[]> = {
  menu: [HINT.move, HINT.open, HINT.back],
  sourceRef: [HINT.move, HINT.open, HINT.back],
  buildTargets: [HINT.move, HINT.select, HINT.confirm, HINT.back],
  env: [HINT.move, HINT.open, HINT.back],
  deployPlan: [HINT.move, HINT.select, HINT.confirm, HINT.back],
  confirm: [HINT.confirm, HINT.back],
  textInput: [HINT.confirm, HINT.back],
  confirmQuit: [HINT.confirm, HINT.back],
  artifactApp: [HINT.move, HINT.open, HINT.back],
  rollbackKind: [HINT.move, HINT.open, HINT.back],
  emptyArtifact: [HINT.confirm, HINT.back],
};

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
  const [stack, dispatch] = useReducer(reduceStack, seed ? pushScreen(ROOT, seed.screen) : ROOT);
  const [flow, setFlow] = React.useState<FlowState>(seed?.flow ?? {});
  const [catalog, setCatalog] = React.useState<RefCatalog | null>(null);
  const [latestRelease, setLatestRelease] = React.useState<string | null>(null);
  // The materialized path is stored TOGETHER WITH the ref it belongs to, so a
  // path materialized for ref A can never be mistaken as ready for ref B (the
  // operator backs up and picks a different ref). `ready` compares the stored
  // ref against the current one — a stale pairing simply doesn't match, which
  // closes the first-render race that a plain `path | null` had.
  const [materialized, setMaterialized] = React.useState<{ ref: SourceRef; path: string } | null>(null);
  const localPath = repoRoot(repo);
  const usingLocalOverride = repo !== undefined || process.env.UNITSYNC_REPO !== undefined;

  const top = topScreen(stack);

  const goMenu = (): void => dispatch({ kind: 'replace', screen: { kind: 'menu' } });

  // Materialize the chosen sourceRef's real repo path for the confirm summary
  // (mirrors wizard.confirmDeploy's `await materializeSourceRef(sourceRef)`).
  React.useEffect(() => {
    if (top.kind !== 'confirm' || !flow.sourceRef) return;
    let cancelled = false;
    const ref = flow.sourceRef;
    void materializeSourceRef(ref)
      .then((path) => {
        if (!cancelled) setMaterialized({ ref, path });
      })
      .catch((err: unknown) => {
        // materializeSourceRef can reject (e.g. `git worktree add` fails on a
        // partial/corrupt worktree). Don't let the rejection escape and crash
        // the process — surface it and return to the menu.
        if (cancelled) return;
        p.log.error(`Could not materialize source ref: ${err instanceof Error ? err.message : String(err)}`);
        goMenu();
      });
    return () => {
      cancelled = true;
    };
  }, [top.kind, flow.sourceRef]);

  // Lazily fetch the ref catalog the first time a sourceRef screen is needed
  // (mirrors index.ts's resolveActionSourceRef: ensureManagedClone + listRefs).
  React.useEffect(() => {
    if (top.kind !== 'sourceRef' || catalog || usingLocalOverride) return;
    let cancelled = false;
    void (async () => {
      // readAccessToken() throws if UNITSYNC_READ_TOKEN is unset; ensureManagedClone/
      // listRefs reject on network/git failure. Catch here so the effect's promise
      // never rejects unhandled (which would crash the process on Node ≥22) — on
      // failure surface the message and drop back to the menu.
      try {
        await ensureManagedClone();
        const c = await listRefs(managedClonePath());
        if (cancelled) return;
        setCatalog(c);
        setLatestRelease(latestReleaseTag(c.releaseTags));
      } catch (err) {
        if (cancelled) return;
        p.log.error(`Could not load ref catalog: ${err instanceof Error ? err.message : String(err)}`);
        goMenu();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [top.kind, catalog, usingLocalOverride]);

  /** Enter the build flow: sourceRef (or straight to env under a local
   * override) with `next: 'build'` — shared by the menu's Build row and the
   * empty-artifact screen's "Go to Build" hand-off. */
  const goBuild = (): void => {
    setFlow({ next: 'build' });
    // --repo/UNITSYNC_REPO short-circuits to the local working copy with no
    // prompt at all (mirrors index.ts's resolveActionSourceRef) — skip the
    // sourceRef screen entirely and go straight to the next step.
    if (usingLocalOverride) {
      setFlow({ next: 'build', sourceRef: { kind: 'local', path: localPath } });
      dispatch({ kind: 'push', screen: { kind: 'env' } });
      return;
    }
    dispatch({ kind: 'push', screen: { kind: 'sourceRef', next: 'build' } });
  };

  const onMenuPick = (action: Action): void => {
    if (action === 'status' || action === 'logs' || action === 'doctor' || action === 'prune') {
      onResolve({ kind: action });
      return;
    }
    if (action === 'quit') return; // MenuScreen routes quit through onQuit
    if (action === 'rollback') {
      dispatch({ kind: 'push', screen: { kind: 'rollbackKind' } });
      return;
    }
    if (action === 'deployArtifact') {
      setFlow({ next: 'deployArtifact' });
      dispatch({ kind: 'push', screen: { kind: 'artifactApp' } });
      return;
    }
    if (action === 'build') {
      goBuild();
      return;
    }
    const next = action === 'migrate' ? 'migrate' : 'deploy';
    setFlow({ next });
    // --repo/UNITSYNC_REPO short-circuits to the local working copy with no
    // prompt at all (mirrors index.ts's resolveActionSourceRef) — skip the
    // sourceRef screen entirely and go straight to the next step.
    if (usingLocalOverride) {
      setFlow({ next, sourceRef: { kind: 'local', path: localPath } });
      dispatch({ kind: 'push', screen: { kind: 'env' } }); // env for build AND deploy now
      return;
    }
    dispatch({ kind: 'push', screen: { kind: 'sourceRef', next: 'deploy' } });
  };

  const onQuitRequest = (): void => dispatch({ kind: 'push', screen: { kind: 'confirmQuit' } });

  /** Resolve a chosen source ref (from the picker or the custom-text screen)
   * and advance to buildTargets (build) or env (deploy/migrate) — mirrors
   * index.ts's resolveActionSourceRef's local-override short-circuit. */
  const resolveSourceRefValue = async (request: SourceRefRequest): Promise<void> => {
    // resolveSourceRef throws for a mistyped custom tag/branch/sha (a common
    // operator slip). Catch it and return to the menu with the message instead
    // of letting the fire-and-forget rejection crash the process (Node ≥22).
    try {
      const ref = usingLocalOverride ? { kind: 'local' as const, path: localPath } : await resolveSourceRef(request);
      setFlow((f) => ({ ...f, sourceRef: ref }));
      dispatch({ kind: 'push', screen: { kind: 'env' } }); // both build and deploy go to env now
    } catch (err) {
      p.log.error(err instanceof Error ? err.message : String(err));
      goMenu();
    }
  };

  const pickToRequest = (value: Exclude<SourceRefPickValue, { kind: 'custom' }>): SourceRefRequest =>
    value.kind === 'local' ? { kind: 'local', path: localPath } : value;

  /** Rollback's first screen: backend resolves immediately (its own picker
   * lives inside rollbackBackendInteractive); frontend reuses the app/env
   * pickers already built for deploy-from-artifact. */
  const onRollbackKindPick = (id: string): void => {
    if (id === 'backend') {
      onResolve({ kind: 'rollback' });
      return;
    }
    setFlow({ next: 'rollbackFrontend' });
    dispatch({ kind: 'push', screen: { kind: 'artifactApp' } });
  };

  /** "Deploy frontend from artifact" and "Rollback → frontend" both pick app
   * then env, with no sourceRef or build step — resolve straight to the leaf
   * once both are chosen. */
  const onArtifactAppPick = (id: string): void => {
    setFlow((f) => ({ ...f, artifactApp: id as FrontendAppKey }));
    dispatch({ kind: 'push', screen: { kind: 'env' } });
  };

  const onEnvPick = (key: string): void => {
    // Only staging is provisioned (production rows render disabled); the
    // ternary already narrows to EnvKey, no cast needed.
    const envKey: EnvKey = key === 'production' ? 'production' : 'staging';
    setFlow((f) => ({ ...f, envKey }));
    if (flow.next === 'deployArtifact' || flow.next === 'rollbackFrontend') {
      if (flow.artifactApp) onResolve({ kind: flow.next, app: flow.artifactApp, envKey });
      return;
    }
    if (flow.next === 'build') dispatch({ kind: 'push', screen: { kind: 'buildTargets' } });
    else if (flow.next === 'migrate') dispatch({ kind: 'push', screen: { kind: 'confirm' } });
    else dispatch({ kind: 'push', screen: { kind: 'deployPlan' } });
  };

  const onDeployPlanPick = (plan: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] }): void => {
    setFlow((f) => ({ ...f, plan }));
    dispatch({ kind: 'push', screen: { kind: 'confirm' } });
  };

  const onBuildTargetsPick = (targets: BuildTargetKey[]): void => {
    if (!flow.sourceRef || !flow.envKey) return; // unreachable: buildTargets only follows env resolution
    onResolve({ kind: 'build', sourceRef: flow.sourceRef, targets, envKey: flow.envKey });
  };

  const onConfirm = (): void => {
    if (!flow.sourceRef) return; // unreachable: confirm only follows sourceRef resolution
    const plan = flow.next === 'migrate'
      ? { deployBackend: false, runMigrate: true, frontends: [] as FrontendAppKey[] }
      : flow.plan;
    if (!plan) return; // unreachable: deploy always gathers a plan first
    onResolve({ kind: flow.next === 'migrate' ? 'migrate' : 'deploy', sourceRef: flow.sourceRef, plan });
  };

  const crumbs = breadcrumb(stack);
  const hints = HINTS[top.kind];

  let body: React.ReactElement;
  switch (top.kind) {
    case 'menu':
      body = <MenuScreen onPick={onMenuPick} onQuit={onQuitRequest} />;
      break;
    case 'confirmQuit':
      body = <ConfirmQuitScreen onQuit={() => onResolve({ kind: 'quit' })} onBack={goMenu} />;
      break;
    case 'sourceRef':
      body = catalog ? (
        <SourceRefScreen
          catalog={catalog}
          latestRelease={latestRelease}
          localPath={localPath}
          onPick={(v) => {
            if (v.kind === 'custom') {
              dispatch({ kind: 'push', screen: { kind: 'textInput', prompt: 'Enter a tag, branch, or commit sha:' } });
            } else {
              void resolveSourceRefValue(pickToRequest(v));
            }
          }}
          onBack={goMenu}
        />
      ) : (
        // Catalog still fetching: render an INERT loading screen (Esc = back to
        // menu), never a live MenuScreen — a keypress during the fetch must not
        // start a second action or push quit-confirm onto the source-ref stack.
        <LoadingScreen message="Loading source refs…" onBack={goMenu} />
      );
      break;
    case 'textInput':
      body = (
        <TextInputScreen
          prompt={top.prompt}
          onSubmit={(value) => void resolveSourceRefValue({ kind: 'custom', value })}
          onBack={() => dispatch({ kind: 'pop' })}
        />
      );
      break;
    case 'env':
      body = <EnvScreen envs={envRows(env)} onPick={onEnvPick} onBack={() => dispatch({ kind: 'pop' })} />;
      break;
    case 'rollbackKind':
      body = (
        <ListPicker
          title="Rollback what?"
          rows={ROLLBACK_KIND_ROWS}
          mode="single"
          onConfirm={(ids) => {
            const id = ids[0];
            if (id) onRollbackKindPick(id);
          }}
          onBack={goMenu}
        />
      );
      break;
    case 'artifactApp':
      body = (
        <ListPicker
          title={flow.next === 'rollbackFrontend' ? 'Which app? (rollback)' : 'Which app? (deploy from artifact — no rebuild)'}
          rows={ARTIFACT_APP_ROWS}
          mode="single"
          onConfirm={(ids) => {
            const id = ids[0];
            if (id) onArtifactAppPick(id);
          }}
          onBack={goMenu}
        />
      );
      break;
    case 'emptyArtifact':
      body = (
        <ListPicker
          title={`No artifacts found for ${flow.artifactApp ?? 'this app'}/${flow.envKey ?? env.key} — build one first?`}
          rows={EMPTY_ARTIFACT_ROWS}
          mode="single"
          onConfirm={(ids) => {
            if (ids[0] === 'build') goBuild();
            else goMenu();
          }}
          onBack={goMenu}
        />
      );
      break;
    case 'deployPlan':
      body = <DeployPlanScreen onPick={onDeployPlanPick} onBack={() => dispatch({ kind: 'pop' })} />;
      break;
    case 'buildTargets':
      body = <BuildTargetsScreen onPick={onBuildTargetsPick} onBack={() => dispatch({ kind: 'pop' })} />;
      break;
    case 'confirm': {
      // For a local-override ref the displayed localPath is already correct; for
      // a managed ref, the path is final only once materializeSourceRef resolves
      // FOR THE CURRENT ref. Comparing the stored pairing's ref to flow.sourceRef
      // means a path materialized for a previously-chosen ref is never treated as
      // ready — no stale-path confirm, even on the first render after a ref swap.
      const pathForCurrentRef =
        materialized && materialized.ref === flow.sourceRef ? materialized.path : null;
      const pathReady = usingLocalOverride || pathForCurrentRef !== null;
      body = (
        <ConfirmScreen
          summary={deployPlanSummary(
            env,
            flow.next === 'migrate' ? { deployBackend: false, runMigrate: true, frontends: [] } : flow.plan,
            pathForCurrentRef ?? localPath,
          )}
          ready={pathReady}
          onConfirm={onConfirm}
          onBack={() => dispatch({ kind: 'pop' })}
        />
      );
      break;
    }
    default:
      body = <MenuScreen onPick={onMenuPick} onQuit={onQuitRequest} />;
  }

  return (
    <Frame envLabel={env.label} region={env.region} crumbs={crumbs} hints={hints}>
      {body}
    </Frame>
  );
}

/** The gated deploy/migrate sequence for interactive mode. The migration-safety
 * gate + the reporter/Ink-view selection live here (interactive always uses the
 * live Ink deploy view); the build→deploy→audit closure and the result
 * renderers come from the shared commands/deploy-orchestration module that
 * command mode (index.ts) also uses — so the backend/migrate sequence has one
 * source of truth and can't drift.
 *
 * Frontends are the one place interactive mode diverges from command mode: any
 * app ticked on the deploy plan is deployed via the artifact path (pick
 * artifact → deployFrontendFromArtifact, the same flow the standalone "Deploy
 * frontend from artifact" menu action uses) rather than a rebuild — the
 * operator never wants an interactive `uct deploy` to build inline. Command
 * mode's `--ci` still rebuilds via deployFrontendsIfSafe (index.ts, untouched).
 * Returns the first app with no artifact (if any), so runShell can seed the
 * empty-artifact → Go-to-Build hand-off exactly like the deployArtifact leaf. */
async function runDeployOrMigrate(
  clients: AwsClients,
  env: EnvConfig,
  sourceRef: SourceRef,
  plan: DeployPlan,
  opts: ParsedArgs,
): Promise<{ readonly emptyArtifactApp?: FrontendAppKey }> {
  const pruneKeep = opts.keep ?? DEFAULT_PRUNE_KEEP;
  let backendOk = true;

  if (plan.deployBackend || plan.runMigrate) {
    if (plan.runMigrate) {
      const safety = await confirmMigrationSafety(clients, env, sourceRef, {
        allowContractMigrations: opts.allowContractMigrations,
        ci: opts.ci,
      });
      if (!safety.ok) {
        p.cancel('Deploy cancelled by migration safety preflight.');
        process.exitCode = 1;
        return {};
      }
    }

    const runDeploy = makeRunDeploy(clients, env, plan, sourceRef, pruneKeep);
    const outcome = await runDeployView(env.label, runDeploy);
    if (outcome.detached) {
      p.log.info('Detached — the deploy continues on ECS. Use "logs"/"status" to watch it.');
      void outcome.deploy.catch(() => {});
      backendOk = false;
    } else {
      backendOk = outcome.result.ok;
      renderDeployResult(outcome.result, plan.deployBackend);
    }
  }

  if (plan.frontends.length === 0) return {};
  if (!frontendsSafeToRun(plan, backendOk)) {
    p.log.warn(
      'Skipping frontend deploy — backend deploy did not complete successfully (or was detached). Re-run frontends after the backend succeeds.',
    );
    if (process.exitCode === undefined) process.exitCode = 1;
    return {};
  }
  for (const app of plan.frontends) {
    const outcome = await runDeployFromArtifact(clients, env, app);
    if (outcome === 'empty') return { emptyArtifactApp: app };
  }
  return {};
}

/** The build leaf — mirrors index.ts's runAction 'build' case verbatim. Takes
 * the envKey chosen on the (now build-routed) env screen and resolves it so
 * the produced artifact is keyed by the chosen env (Steps 0–2: staging is the
 * only env stood up, so resolveEnv returns the same config the shell already
 * runs under — but future envs thread correctly from here). */
async function runBuild(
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

/** Deploy-from-artifact leaf: list the app's env-filtered artifacts, let the
 * operator pick one via the shared list-picker, then deploy it — no build.
 * An empty list resolves to `'empty'` instead of prompting here: runShell
 * re-enters the selection Ink app on the emptyArtifact screen so the "Go to
 * Build" hand-off is a stack navigation, not an inline build call. */
async function runDeployFromArtifact(
  clients: AwsClients,
  env: EnvConfig,
  app: FrontendAppKey,
): Promise<'empty' | 'done'> {
  const rows = await listArtifacts(clients, app, env.key);
  if (rows.length === 0) return 'empty';
  const picked = await runListPicker({
    title: `Deploy ${app} from artifact → ${env.label}`,
    rows: artifactPickerRows(rows, Date.now()),
    mode: 'single',
  });
  const artifactKey = picked.confirmed ? picked.ids[0] : undefined;
  if (!artifactKey) {
    p.cancel('Deploy from artifact cancelled.');
    return 'done';
  }
  const result = await deployFrontendFromArtifact(clients, env, { app, artifactKey }, { reporter: clackReporter() });
  if (result.ok) {
    p.log.success(`Deployed ${app} from ${artifactKey} ✔`);
  } else {
    p.log.error(`Deploy from artifact failed at ${result.failedStage}: ${result.reason ?? 'unknown error'}`);
    process.exitCode = 1;
  }
  return 'done';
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
    seed = undefined;
    try {
      switch (action.kind) {
        case 'quit':
          running = false;
          break;
        case 'status':
          await runDashboard(clients, env);
          break;
        case 'logs':
          await showLogs(clients, env, deps.opts.sinceMinutes ?? 10);
          break;
        case 'doctor':
          await runDoctor(clients, env, deps.opts.json);
          break;
        case 'rollback':
          await rollbackBackendInteractive(clients, env);
          break;
        case 'prune':
          await pruneTaskDefinitionsInteractive(clients, env, deps.opts.keep ?? DEFAULT_PRUNE_KEEP);
          break;
        case 'build':
          await runBuild(clients, action.sourceRef, action.targets, action.envKey);
          break;
        case 'deploy':
        case 'migrate': {
          const outcome = await runDeployOrMigrate(clients, env, action.sourceRef, action.plan, deps.opts);
          if (outcome.emptyArtifactApp) {
            seed = {
              screen: { kind: 'emptyArtifact' },
              flow: { artifactApp: outcome.emptyArtifactApp, envKey: env.key },
            };
          }
          break;
        }
        case 'deployArtifact': {
          const outcome = await runDeployFromArtifact(clients, resolveEnv(action.envKey), action.app);
          if (outcome === 'empty') {
            seed = {
              screen: { kind: 'emptyArtifact' },
              flow: { artifactApp: action.app, envKey: action.envKey },
            };
          }
          break;
        }
        case 'rollbackFrontend':
          await rollbackFrontendInteractive(clients, resolveEnv(action.envKey), action.app);
          break;
      }
    } catch (err) {
      p.log.error(err instanceof Error ? err.message : String(err));
    }
  }
}

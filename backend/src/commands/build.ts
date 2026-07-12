/**
 * File: backend/src/commands/build.ts
 * Purpose: Build + push selected images to ECR and resolve their immutable
 *   digests. Backend + Flyway are fully wired; frontend targets (cac/platform)
 *   build locally here — frontend DEPLOY (S3 sync + CloudFront invalidation)
 *   lives in commands/deploy-frontend.ts.
 * Consumers: backend/src/commands/deploy-orchestration.ts, backend/src/control-tower.ts, cli/src/cli/args.ts, cli/src/commands/dry-run.ts, cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/BuildTargetsScreen.tsx, cli/src/ui/shell/run-build-leaf.ts, cli/src/ui/shell/selection-flow-handlers.ts, cli/src/ui/shell/selection-types.ts, cli/src/ui/shell/use-selection-flow.ts, cli/src/ui/wizard.ts
 * Feature: UnitSync deploy control tower — build orchestration.
 */

import { execFileSync } from 'node:child_process';
import type { AwsClients } from '../aws/clients.js';
import type { EnvConfig, EnvKey, FrontendAppKey } from '../config/environments.js';
import { frontendApp } from '../config/environments.js';
import { ecrLogin, imageDigestForTag } from '../aws/ecr.js';
import { silentReporter, type DeployReporter } from '../reporter.js';
import {
  buildTargets,
  dockerLogin,
  buildAndPush,
  assertAppRepo,
  deployTag,
  flywayTag,
  type BackendImage,
} from '../build/docker.js';
import { materializeSourceRef, cleanGitEnv, type SourceRef } from '../build/source-ref.js';
import { resolveBuildIdentity } from '../build/deployment-env.js';
import { buildFrontendApp, frontendLabel } from '../build/frontends.js';
import { artifactKey, artifactMetadata, packArtifact, uploadArtifact } from '../build/frontend-artifact.js';
import { frontendStampBody } from '../build/frontend-identity.js';
import { safeUsername } from '../audit.js';

export type BuildTargetKey = BackendImage | 'cac' | 'platform';

interface BuiltImage {
  readonly target: BackendImage;
  readonly tag: string;
  readonly digest: string;
  /** Where this digest came from; inline deploy accepts buildx only. */
  readonly digestSource: 'buildx' | 'ecr-tag';
  /** Immutable deploy ref: registry/repo@sha256:… */
  readonly ref: string;
}

export interface BuildBackendDeps {
  readonly ecrLogin: typeof ecrLogin;
  readonly dockerLogin: typeof dockerLogin;
  readonly imageDigestForTag: typeof imageDigestForTag;
  readonly buildAndPush: typeof buildAndPush;
  readonly resolveBuildIdentity: typeof resolveBuildIdentity;
  readonly flywayTag: typeof flywayTag;
}

const buildBackendDeps: BuildBackendDeps = {
  ecrLogin,
  dockerLogin,
  imageDigestForTag,
  buildAndPush,
  resolveBuildIdentity,
  flywayTag,
};

interface FrontendBuildOutput {
  readonly target: FrontendAppKey;
  readonly outputDir: string;
  readonly version: string;
  readonly artifactKey: string;
  readonly sizeBytes: number;
}

export interface BuildResult {
  readonly images: BuiltImage[];
  readonly frontends: FrontendBuildOutput[];
  /** App-repo commit the backend images were built from (audit trail). */
  readonly gitSha?: string;
  /** The resolved source ref the backend images were built from. */
  readonly sourceRef?: SourceRef;
}

/** Resolve the current git SHA of the app repo (full 40-char). */
export function gitSha(root: string): string {
  const out = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', env: cleanGitEnv() }).trim();
  if (!/^[0-9a-f]{40}$/.test(out)) throw new Error(`Unexpected git SHA '${out}' in ${root}`);
  return out;
}

/** The app repo is the complete build context, including untracked migrations
 * and Vite inputs. A version may never name a dirty filesystem snapshot. */
function assertCleanGitTree(root: string): void {
  const dirty = execFileSync('git', ['status', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
    env: cleanGitEnv(),
  }).trim();
  if (dirty) throw new Error('Refusing to publish a dirty UnitSync tree. Commit, stash, or remove every changed and untracked file first.');
}

/** Build + push the backend/flyway targets that were selected; return refs
 * plus the exact SHA the images were built from (audit trail). */
export async function buildBackendImages(
  clients: AwsClients,
  env: EnvConfig,
  targets: BackendImage[],
  sourceRef: SourceRef,
  reporter: DeployReporter = silentReporter(),
  deps: BuildBackendDeps = buildBackendDeps,
): Promise<{ images: BuiltImage[]; gitSha: string }> {
  const root = await materializeSourceRef(sourceRef);
  assertAppRepo(root); // fail before building if this isn't the app repo
  assertCleanGitTree(root);
  const sha = gitSha(root);
  const all = buildTargets(env);
  // The deployment identity baked into the backend image (env-first, read by
  // backend/src/version.ts on /internal/version). Computed ONCE — it is the same
  // for every target in this run — from the same SourceRef the frontend footers
  // derive from, so backend and frontends never drift.
  const identity = await deps.resolveBuildIdentity(sourceRef, root);
  const buildEnv = identity.env;
  if (buildEnv.UNITSYNC_VERSION === 'dev') {
    throw new Error('Refusing to publish version dev. Fetch the selected ref with full tags before building.');
  }
  const selectedTargets: BackendImage[] = targets.includes('backend') || targets.includes('flyway')
    ? ['backend', 'flyway']
    : [];

  reporter.stageStart('build', 'Authenticating docker to ECR');
  try {
    const cred = await deps.ecrLogin(clients, env);
    await deps.dockerLogin(cred, root);
  } catch (e) {
    reporter.stageFailed('build', `ECR login failed: ${(e as Error).message}`);
    throw e;
  }
  reporter.stageProgress('build', 'ECR login ✔');

  const tags: Record<BackendImage, string> = {
    backend: deployTag(buildEnv.UNITSYNC_VERSION),
    flyway: await deps.flywayTag(root),
  };

  const existing = new Map<BackendImage, string | null>();
  for (const key of selectedTargets) {
    existing.set(key, await deps.imageDigestForTag(clients, env, all[key].repo, tags[key]));
  }
  const existingCount = [...existing.values()].filter(Boolean).length;
  if (existingCount === selectedTargets.length) {
    reporter.stageDetail('build', ['All selected immutable images already exist; reusing their digests.']);
  }

  const built: BuiltImage[] = [];
  for (const key of selectedTargets) {
    const target = all[key];
    const existingDigest = existing.get(key);
    if (existingDigest) {
      built.push({
        target: key,
        tag: tags[key],
        digest: existingDigest,
        digestSource: 'ecr-tag',
        ref: `${env.ecr.registry}/${target.repo}@${existingDigest}`,
      });
      reporter.stageDetail('build', [`${key} already has ${tags[key]}; reusing its immutable digest`]);
      continue;
    }
    reporter.stageProgress('build', `Building ${key} (linux/amd64) → ECR`);
    let digest: string;
    try {
      ({ digest } = await deps.buildAndPush(
        target,
        env,
        root,
        sha,
        tags[key],
        buildEnv,
        (line) => reporter.stageLog('build', line),
      ));
    } catch (e) {
      reporter.stageFailed('build', `${key} build failed: ${(e as Error).message}`);
      throw e;
    }
    const ref = `${env.ecr.registry}/${target.repo}@${digest}`;
    built.push({ target: key, tag: tags[key], digest, digestSource: 'buildx', ref });
    reporter.stageDetail('build', [`${key} pushed ${tags[key]} (${digest.slice(0, 19)}…) ✔`]);
  }
  reporter.stageDone('build', `Built + pushed ${built.map((b) => b.target).join(', ')} ✔`);
  return { images: built, gitSha: sha };
}

/** Build backend images and/or local frontend artifacts for a selected target set. */
export async function buildTargetsForSelection(
  clients: AwsClients,
  env: EnvConfig,
  targets: readonly BuildTargetKey[],
  sourceRef: SourceRef,
  envKey: EnvKey,
  reporter: DeployReporter = silentReporter(),
): Promise<BuildResult> {
  const backendTargets = targets.filter((t): t is BackendImage => t === 'backend' || t === 'flyway');
  const frontendTargets = targets.filter((t): t is FrontendAppKey =>
    t === 'cac' || t === 'platform',
  );

  // The SHA comes from the SAME resolution the images were tagged/built with —
  // never re-derived, so the audit record cannot drift from the artifacts.
  const backendBuild =
    backendTargets.length > 0
      ? await buildBackendImages(clients, env, backendTargets, sourceRef, reporter)
      : undefined;
  const images = backendBuild?.images ?? [];

  const root = await materializeSourceRef(sourceRef);
  const frontends: FrontendBuildOutput[] = [];
  // Frontends are the 'build' stage too. When there was no backend build to
  // open the stage, open it here so clack shows a spinner; otherwise reuse the
  // stage backend already started.
  const frontendOpensStage = frontendTargets.length > 0 && backendTargets.length === 0;
  if (frontendOpensStage) reporter.stageStart('build', 'Building frontend artifact(s) locally');
  // Frontend builds upload to the shared artifact bucket, so the first one that
  // will actually build must pass the same app-repo marker check backend builds
  // run — otherwise a mistyped --repo/UNITSYNC_REPO pointing at any dir with a
  // cac/platform build script could seed a deployable artifact from outside the
  // app repo. Gate only when a target is genuinely provisioned (so an
  // all-unprovisioned run still just skips), and only when backend didn't
  // already validate `root`.
  let appRepoAsserted = backendTargets.length > 0;
  for (const target of frontendTargets) {
    const app = frontendApp(env, target);
    if (!app) {
      // Not provisioned in this env — skip with a note.
      reporter.stageDetail('build', [`${frontendLabel(target)} not provisioned for ${env.key} — skipped`]);
      continue;
    }
    if (!appRepoAsserted) {
      assertAppRepo(root);
      appRepoAsserted = true;
    }
    reporter.stageProgress('build', `Building ${frontendLabel(target)} locally`);
    try {
      assertCleanGitTree(root);
      const identity = await resolveBuildIdentity(sourceRef, root);
      const idEnv = identity.env;
      if (idEnv.UNITSYNC_VERSION === 'dev') {
        throw new Error('Refusing to publish version dev. Fetch the selected ref with full tags before building.');
      }
      const outputDir = await buildFrontendApp(
        root,
        app,
        idEnv,
        (l) => reporter.stageLog('build', l),
      );
      reporter.stageDetail('build', [`${frontendLabel(target)} built ✔`]);

      // The sha comes from the SAME resolution the backend images were tagged
      // with when one was built this run (never re-derived, so the artifact
      // can't drift from the image); for a frontend-only run, derive it from
      // the identity env — consistent with the #963 stamp baked into the bundle.
      reporter.stageProgress('build', `Packing ${frontendLabel(target)} artifact`);
      const buf = await packArtifact(outputDir);
      const key = artifactKey(target, idEnv.UNITSYNC_VERSION, envKey);
      reporter.stageProgress('build', `Uploading ${frontendLabel(target)} artifact → ${key}`);
      // Full stamp (not the bare idEnv.UNITSYNC_VERSION) so this artifact's
      // uct-version matches what a rebuild deploy later writes to live
      // index.html — the rollback LIVE-lock match requires identical formats
      // on both deploy paths (see frontend-artifact.ts's artifactMetadata).
      const stamp = frontendStampBody(idEnv, root);
      await uploadArtifact(clients, key, buf, artifactMetadata(idEnv, new Date().toISOString(), safeUsername(), stamp));
      frontends.push({
        target,
        outputDir,
        version: idEnv.UNITSYNC_VERSION,
        artifactKey: key,
        sizeBytes: buf.length,
      });
      reporter.stageDetail('build', [`${frontendLabel(target)} artifact uploaded (${(buf.length / 1e6).toFixed(1)} MB) ✔`]);
    } catch (e) {
      reporter.stageFailed('build', `${frontendLabel(target)} build failed: ${(e as Error).message}`);
      throw e;
    }
  }
  if (frontendOpensStage) reporter.stageDone('build', 'Frontend artifact(s) built ✔');

  return { images, frontends, ...(backendBuild ? { gitSha: backendBuild.gitSha } : {}), sourceRef };
}

/** Why a frontend deploy is unavailable for this env (deploy gate off). */
export function frontendDeployBlockedReason(env: EnvConfig): string {
  return (
    `Frontend deploy is disabled for env '${env.key}' (frontends.deployEnabled=false).\n` +
    `Apply enable_frontend_deploy in the infra repo (grants the app-deploy role\n` +
    `s3:PutObject/DeleteObject + cloudfront:CreateInvalidation), then set\n` +
    `deployEnabled: true in src/config/environments.ts. You can still BUILD locally.`
  );
}

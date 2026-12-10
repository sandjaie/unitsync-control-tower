/**
 * File: backend/src/config/environments.ts
 * Purpose: The single source of truth for every AWS resource the deploy tool
 *   touches, per environment. Loads the portfolio example or a private config.
 * Consumers: backend/src/aws/alb.ts, backend/src/aws/artifacts.ts, backend/src/aws/clients.ts, backend/src/aws/ecr.ts, backend/src/aws/ecs.ts, backend/src/aws/health.ts, backend/src/aws/logs.ts, backend/src/aws/status.ts, backend/src/build/docker.ts, backend/src/build/frontend-artifact.ts, backend/src/build/frontends.ts, backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts, backend/src/commands/deploy-orchestration.ts, backend/src/commands/deploy-stages.ts, backend/src/commands/deploy.ts, backend/src/commands/doctor.ts, backend/src/commands/migration-safety.ts, backend/src/commands/status.ts, backend/src/config/infra-contract.ts, backend/src/control-tower.ts, cli/src/cli/args.ts, cli/src/commands/doctor.ts, cli/src/commands/dry-run.ts, cli/src/commands/logs.ts, cli/src/commands/prune.ts, cli/src/commands/rollback.ts, cli/src/commands/run-action-handlers.ts, cli/src/commands/status.ts, cli/src/index.ts, cli/src/ui/dashboard/Dashboard.tsx, cli/src/ui/dashboard/DashboardBody.tsx, cli/src/ui/dashboard/use-dashboard-poll.ts, cli/src/ui/shell/DeployPlanScreen.tsx, cli/src/ui/shell/SelectionScreenRouter.tsx, cli/src/ui/shell/Shell.tsx, cli/src/ui/shell/dispatch-resolved-action.ts, cli/src/ui/shell/run-build-leaf.ts, cli/src/ui/shell/run-deploy-from-artifact.ts, cli/src/ui/shell/run-deploy-or-migrate.ts, cli/src/ui/shell/selection-constants.ts, cli/src/ui/shell/selection-flow-handlers.ts, cli/src/ui/shell/selection-helpers.ts, cli/src/ui/shell/selection-types.ts, cli/src/ui/shell/use-selection-flow.ts, cli/src/ui/wizard.ts
 * Feature: UnitSync deploy control tower — environment/resource registry.
 */

import { readFileSync } from 'node:fs';
import example from './staging.example.json' with { type: 'json' };

/** A fully-resolved environment target (staging today; prod when its stack lands). */
export interface EnvConfig {
  readonly key: EnvKey;
  readonly label: string;
  /** Named AWS CLI/SSO profile — every SDK client is pinned to this, never the default. */
  readonly profile: string;
  readonly accountId: string;
  readonly region: string;
  readonly ecr: {
    readonly registry: string;
    /** The account that OWNS the ECR repos — cross-account (shared) from the env's own account. */
    readonly registryAccountId: string;
    readonly backendRepo: string;
    readonly migrateRepo: string;
  };
  readonly ecs: {
    readonly cluster: string;
    readonly service: string;
    readonly backendTaskFamily: string;
    readonly flywayTaskFamily: string;
    readonly backendContainer: string;
    readonly flywayContainer: string;
    readonly executionRoleArn: string;
    readonly taskRoleArn: string;
    readonly taskCpu: string;
    readonly taskMemory: string;
    readonly containerPort: number;
  };
  readonly rds: {
    readonly instanceId: string;
    readonly endpoint: string;
    readonly port: number;
    readonly database: string;
    readonly user: string;
    readonly passwordSecretArn: string;
  };
  readonly redis: {
    readonly endpoint: string;
    readonly port: number;
  };
  readonly storage: {
    readonly mediaBucket: string;
    readonly uploadsBucket: string;
    readonly reportsBucket: string;
  };
  readonly network: {
    readonly subnets: readonly string[];
    readonly securityGroups: readonly string[];
    readonly assignPublicIp: 'ENABLED' | 'DISABLED';
  };
  readonly logs: {
    readonly backendGroupArn: string;
    readonly flywayGroupArn: string;
  };
  readonly secrets: {
    readonly runtimeArn: string;
    readonly runtimeKeys: readonly string[];
    readonly databaseUrlArn: string;
    readonly redisAuthTokenArn: string;
  };
  readonly parameters: {
    readonly whatsappPublicPhoneE164: string;
  };
  readonly alb: {
    readonly targetGroupArn: string;
  };
  readonly api: {
    /** Public API host for /healthz + /readyz smoke checks. */
    readonly baseHost: string;
    readonly baseDomain: string;
    readonly platformAdminHost: string;
  };
  /** Static frontend apps — per-app S3 bucket + CloudFront distribution + the
   *  VITE_* baked at build time. An app absent from `apps` is not provisioned. */
  readonly frontends: {
    /** Master gate — true once the app-deploy role has S3/CloudFront perms. */
    readonly deployEnabled: boolean;
    readonly apps: Partial<Record<FrontendAppKey, FrontendApp>>;
  };
}

export type EnvKey = 'staging' | 'production';

export type FrontendAppKey = 'cac' | 'platform';

export const FRONTEND_KEYS: readonly FrontendAppKey[] = ['cac', 'platform'];

/** Short env slug used in artifact S3 keys (`stg` / `prod`). */
export function artifactEnvSlug(env: EnvKey): 'stg' | 'prod' {
  if (env === 'staging') return 'stg';
  if (env === 'production') return 'prod';
  throw new Error('Unsupported artifact environment.');
}

export interface FrontendApp {
  /** App dir under the repo root, e.g. 'community-admin'. */
  readonly buildDir: string;
  /** Build output dir under buildDir: 'dist' (Vite) or 'build' (Docusaurus). */
  readonly outputDir: string;
  readonly bucket: string;
  readonly distributionId: string;
  /** Per-env VITE_* injected into the build process env (baked into the bundle). */
  readonly viteEnv: Readonly<Record<string, string>>;
}

/** ECS awslogs options take a group name, while Terraform publishes its ARN. */
export function backendLogGroupName(env: EnvConfig): string {
  return logGroupName(env.logs.backendGroupArn);
}

export function flywayLogGroupName(env: EnvConfig): string {
  return logGroupName(env.logs.flywayGroupArn);
}

function logGroupName(arn: string): string {
  const marker = ':log-group:';
  const index = arn.indexOf(marker);
  if (index < 0) throw new Error(`Invalid CloudWatch log group ARN: ${arn}`);
  return arn.slice(index + marker.length).replace(/:\*$/, '');
}

/** Validate a complete private config before constructing any AWS clients. */
function validateShape<T>(value: unknown, template: T, path: string): asserts value is T {
  if (Array.isArray(template)) {
    if (!Array.isArray(value) || value.length === 0) throw new Error(`Expected a nonempty array at ${path}`);
    for (const item of value) validateShape(item, template[0], path);
  } else if (template !== null && typeof template === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Expected an object at ${path}`);
    for (const [name, field] of Object.entries(template)) {
      validateShape((value as Record<string, unknown>)[name], field, `${path}.${name}`);
    }
  } else if (typeof value !== typeof template || value === '') {
    throw new Error(`Invalid value at ${path}`);
  }
}

function loadConfig(): { staging: EnvConfig; artifactsBucket: string } {
  const path = process.env.UCT_CONFIG_FILE;
  const config: unknown = path ? JSON.parse(readFileSync(path, 'utf8')) : example;
  validateShape(config, example, 'config');
  if (config.staging.key !== 'staging' ||
      !/^\d{12}$/.test(config.staging.accountId)) {
    throw new Error('Invalid staging identity or network mode in UCT config');
  }
  const mode = config.staging.network.assignPublicIp;
  if (mode !== 'ENABLED' && mode !== 'DISABLED') throw new Error('Invalid staging network mode');
  return {
    artifactsBucket: config.artifactsBucket,
    staging: { ...config.staging, key: 'staging', network: { ...config.staging.network, assignPublicIp: mode } },
  };
}

const config = loadConfig();

/** Production — not stood up (Phase E). Referencing it must fail loudly. */
export const ENVIRONMENTS: Partial<Record<EnvKey, EnvConfig>> = {
  staging: config.staging,
  // production: filled in when the prod stack is applied (Epic 62 Phase E).
};

/** The shared-account S3 bucket holding frontend build artifacts (per-env tars
 *  under frontend/<app>/<slug>-<sha7>-<env>.tar.gz). Account-level, not per-env:
 *  one bucket in the shared account (`ecr.registryAccountId`) serves every env,
 *  reached by name from that env's own S3 client; access is gated by the bucket
 *  resource policy. Lives here so every AWS resource name stays in one file. */
export const ARTIFACTS_BUCKET = config.artifactsBucket;

/** Resolve an environment or throw a clear, actionable error. */
export function resolveEnv(key: EnvKey): EnvConfig {
  const env = ENVIRONMENTS[key];
  if (!env) {
    throw new Error(
      key === 'production'
        ? 'Production is not stood up yet (Epic 62 Phase E). Only --env staging is available.'
        : `Unknown environment '${key}'. Available: ${Object.keys(ENVIRONMENTS).join(', ')}`,
    );
  }
  return env;
}

/** Resolve a configured frontend app, or undefined if not provisioned. */
export function frontendApp(env: EnvConfig, key: FrontendAppKey): FrontendApp | undefined {
  return env.frontends.apps[key];
}

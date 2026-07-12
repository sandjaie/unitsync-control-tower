/**
 * File: backend/src/config/environments.ts
 * Purpose: The single source of truth for every AWS resource the deploy tool
 *   touches, per environment. Every literal here comes from the infra repo's
 *   `dump-staging-outputs.sh --flat` (Terragrunt outputs); when infra changes
 *   a resource name, this is the ONE place to update.
 * Consumers: backend/src/aws/alb.ts, backend/src/aws/artifacts.ts, backend/src/aws/clients.ts, backend/src/aws/ecr.ts, backend/src/aws/ecs.ts, backend/src/aws/health.ts, backend/src/aws/logs.ts, backend/src/aws/status.ts, backend/src/build/docker.ts, backend/src/build/frontend-artifact.ts, backend/src/build/frontends.ts, backend/src/commands/build.ts, backend/src/commands/deploy-frontend.ts, backend/src/commands/deploy-orchestration.ts, backend/src/commands/deploy-stages.ts, backend/src/commands/deploy.ts, backend/src/commands/doctor.ts, backend/src/commands/migration-safety.ts, backend/src/commands/status.ts, backend/src/config/infra-contract.ts, backend/src/control-tower.ts, cli/src/cli/args.ts, cli/src/commands/deploy-orchestration.ts, cli/src/commands/doctor.ts, cli/src/commands/dry-run.ts, cli/src/commands/logs.ts, cli/src/commands/prune.ts, cli/src/commands/rollback.ts, cli/src/commands/run-action-handlers.ts, cli/src/commands/status.ts, cli/src/index.ts, cli/src/ui/dashboard/Dashboard.tsx, cli/src/ui/dashboard/DashboardBody.tsx, cli/src/ui/dashboard/use-dashboard-poll.ts, cli/src/ui/shell/DeployPlanScreen.tsx, cli/src/ui/shell/SelectionScreenRouter.tsx, cli/src/ui/shell/Shell.tsx, cli/src/ui/shell/dispatch-resolved-action.ts, cli/src/ui/shell/run-build-leaf.ts, cli/src/ui/shell/run-deploy-from-artifact.ts, cli/src/ui/shell/run-deploy-or-migrate.ts, cli/src/ui/shell/selection-constants.ts, cli/src/ui/shell/selection-flow-handlers.ts, cli/src/ui/shell/selection-helpers.ts, cli/src/ui/shell/selection-types.ts, cli/src/ui/shell/use-selection-flow.ts, cli/src/ui/wizard.ts
 * Feature: UnitSync deploy control tower — environment/resource registry.
 */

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

/**
 * Staging — every value from the infra Terragrunt outputs (2026-07-02).
 * Account 928747699841, region ap-south-1. ECR is cross-account in the shared
 * account 494506752611.
 */
const STAGING: EnvConfig = {
  key: 'staging',
  label: 'Staging',
  profile: 'unitsync-staging-admin',
  accountId: '928747699841',
  region: 'ap-south-1',
  ecr: {
    registry: '494506752611.dkr.ecr.ap-south-1.amazonaws.com',
    // ECR repos live in the SHARED account, cross-account from staging (928…).
    // DescribeImages must pass this as registryId or it queries the wrong account.
    registryAccountId: '494506752611',
    backendRepo: 'us-shared-ap-south-1-ecr-repository-backend-api-reg-01',
    migrateRepo: 'us-shared-ap-south-1-ecr-repository-migrate-reg-01',
  },
  ecs: {
    cluster: 'us-stg-ap-south-1-ecs-cluster-main-reg-01',
    service: 'us-stg-ap-south-1-ecs-service-backend-api-reg-01',
    backendTaskFamily: 'us-stg-ap-south-1-ecs-task-backend-api-reg-01',
    flywayTaskFamily: 'us-stg-ap-south-1-ecs-task-flyway-migrate-reg-01',
    backendContainer: 'backend-api',
    flywayContainer: 'flyway-migrate',
    executionRoleArn:
      'arn:aws:iam::928747699841:role/us-stg-ap-south-1-iam-role-ecs-execution-reg-01',
    taskRoleArn: 'arn:aws:iam::928747699841:role/us-stg-ap-south-1-iam-role-ecs-task-reg-01',
    taskCpu: '512',
    taskMemory: '1024',
    containerPort: 3000,
  },
  rds: {
    instanceId: 'us-stg-ap-south-1-rds-postgres-core-reg-01',
    endpoint: 'us-stg-ap-south-1-rds-postgres-core-reg-01.c7aqmiamqit3.ap-south-1.rds.amazonaws.com',
    port: 5432,
    database: 'unitsync',
    user: 'app',
    passwordSecretArn:
      'arn:aws:secretsmanager:ap-south-1:928747699841:secret:rds!db-dc5eae4b-13c8-42ca-a68d-7ece661f647a-SI8NVn',
  },
  redis: {
    endpoint: 'master.us-stg-valkey-core-01.qoowiy.aps1.cache.amazonaws.com',
    port: 6379,
  },
  storage: {
    mediaBucket: 'us-stg-ap-south-1-s3-media-reg-01',
    uploadsBucket: 'us-stg-ap-south-1-s3-uploads-reg-01',
    reportsBucket: 'us-stg-ap-south-1-s3-reports-reg-01',
  },
  network: {
    // Backend subnets = the public subnets (assignPublicIp ENABLED, no NAT — Phase A non-goal).
    subnets: ['subnet-0de14d4119d075412', 'subnet-0dbbe4f287635637d'],
    securityGroups: ['sg-0bb11f077fe67d422'],
    assignPublicIp: 'ENABLED',
  },
  logs: {
    backendGroupArn:
      'arn:aws:logs:ap-south-1:928747699841:log-group:/ecs/us-stg-ap-south-1-backend-api',
    flywayGroupArn:
      'arn:aws:logs:ap-south-1:928747699841:log-group:/ecs/us-stg-ap-south-1-flyway-migrate',
  },
  secrets: {
    runtimeArn:
      'arn:aws:secretsmanager:ap-south-1:928747699841:secret:/us/stg/backend/runtime-hy3Wzc',
    runtimeKeys: [
      'WHATSAPP_APP_SECRET',
      'WHATSAPP_VERIFY_TOKEN',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_APP_ID',
      'WHATSAPP_BUSINESS_ACCOUNT_ID',
      'WHATSAPP_PHONE_NUMBER_ID',
      'PLATFORM_TOTP_ENCRYPTION_KEY',
      'INTERNAL_OPS_TOKEN',
    ],
    databaseUrlArn:
      'arn:aws:secretsmanager:ap-south-1:928747699841:secret:/us/stg/backend/database-url-zpKveU',
    redisAuthTokenArn:
      'arn:aws:secretsmanager:ap-south-1:928747699841:secret:/us/stg/cache/valkey/auth-token-8tltKl',
  },
  parameters: {
    whatsappPublicPhoneE164: '/us/stg/backend/config/WHATSAPP_PUBLIC_PHONE_E164',
  },
  alb: {
    targetGroupArn:
      'arn:aws:elasticloadbalancing:ap-south-1:928747699841:targetgroup/us-stg-api-tg-01/41e03e1c09fcd638',
  },
  api: {
    baseHost: 'api.stg.unitsync.one',
    baseDomain: 'stg.unitsync.one',
    platformAdminHost: 'platform.stg.unitsync.one',
  },
  frontends: {
    deployEnabled: true,
    apps: {
      cac: {
        buildDir: 'community-admin',
        outputDir: 'dist',
        bucket: 'us-stg-ap-south-1-s3-cac-gbl-01',
        distributionId: 'E1QGCHT7WN13S0',
        viteEnv: {
          VITE_BASE_DOMAIN: 'stg.unitsync.one',
          VITE_API_URL: 'https://api.stg.unitsync.one',
        },
      },
      platform: {
        buildDir: 'platform-admin',
        outputDir: 'dist',
        bucket: 'us-stg-ap-south-1-s3-platform-admin-gbl-01',
        distributionId: 'E21R0HO9O7DO3R',
        // VITE_BASE_DOMAIN is read by platform-admin's onboarding HandoffStep to
        // build CAC/guard URLs; without it the app falls back to the prod domain
        // 'unitsync.one', so a staging build must bake the staging base domain.
        viteEnv: {
          VITE_API_URL: 'https://api.stg.unitsync.one',
          VITE_BASE_DOMAIN: 'stg.unitsync.one',
        },
      },
    },
  },
};

/** Production — not stood up (Phase E). Referencing it must fail loudly. */
export const ENVIRONMENTS: Partial<Record<EnvKey, EnvConfig>> = {
  staging: STAGING,
  // production: filled in when the prod stack is applied (Epic 62 Phase E).
};

/** The shared-account S3 bucket holding frontend build artifacts (per-env tars
 *  under frontend/<app>/<slug>-<sha7>-<env>.tar.gz). Account-level, not per-env:
 *  one bucket in the shared account (`ecr.registryAccountId`) serves every env,
 *  reached by name from that env's own S3 client; access is gated by the bucket
 *  resource policy. Lives here so every AWS resource name stays in one file. */
export const ARTIFACTS_BUCKET = 'us-shared-ap-south-1-s3-artifacts-reg-01';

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

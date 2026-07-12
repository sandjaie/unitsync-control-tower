/**
 * File: backend/src/aws/ecs.ts
 * Purpose: Typed ECS operations for the deploy path — render and register the
 *   UCT-owned backend/Flyway task-definition specs, validate every secret
 *   reference, run the Flyway migrator as a gated one-shot task, roll the service with the
 *   deployment circuit breaker, and roll back to a prior revision. Uses the
 *   AWS SDK directly, so there is no jq field-stripping or CLI-text parsing —
 *   the SDK's RegisterTaskDefinition input type structurally excludes the
 *   read-only describe-only fields, which is why this avoids the whole class
 *   of bugs the YAML+jq approach had.
 * Consumers: backend/src/commands/deploy-stages.ts, backend/src/commands/deploy.ts, backend/src/commands/migration-safety.ts, backend/src/commands/status.ts, backend/src/control-tower.ts, cli/src/commands/dry-run.ts, cli/src/commands/prune.ts, cli/src/commands/rollback.ts
 * Feature: UnitSync deploy control tower — ECS deploy mechanics.
 */

import {
  DescribeTaskDefinitionCommand,
  RegisterTaskDefinitionCommand,
  RunTaskCommand,
  UpdateServiceCommand,
  DeregisterTaskDefinitionCommand,
  DescribeServicesCommand,
  DescribeTasksCommand,
  ListTaskDefinitionsCommand,
  waitUntilTasksStopped,
  type RegisterTaskDefinitionCommandInput,
  type ContainerOverride,
  type Deployment,
  type KeyValuePair,
  type Service,
} from '@aws-sdk/client-ecs';
import { DescribeSecretCommand } from '@aws-sdk/client-secrets-manager';
import { GetParametersCommand } from '@aws-sdk/client-ssm';
import type { AwsClients } from './clients.js';
import {
  backendLogGroupName,
  flywayLogGroupName,
  type EnvConfig,
} from '../config/environments.js';
import { deployTagSha } from '../build/docker.js';

const runtimeSecrets = (env: EnvConfig) =>
  env.secrets.runtimeKeys.map((name) => ({
    name,
    valueFrom: `${env.secrets.runtimeArn}:${name}::`,
  }));

/** Render the complete backend deploy artifact without consulting an older revision. */
export function backendTaskDefinition(
  env: EnvConfig,
  image: string,
): RegisterTaskDefinitionCommandInput {
  return {
    family: env.ecs.backendTaskFamily,
    taskRoleArn: env.ecs.taskRoleArn,
    executionRoleArn: env.ecs.executionRoleArn,
    networkMode: 'awsvpc',
    requiresCompatibilities: ['FARGATE'],
    cpu: env.ecs.taskCpu,
    memory: env.ecs.taskMemory,
    containerDefinitions: [
      {
        name: env.ecs.backendContainer,
        image,
        essential: true,
        portMappings: [
          {
            containerPort: env.ecs.containerPort,
            hostPort: env.ecs.containerPort,
            protocol: 'tcp',
          },
        ],
        secrets: [
          { name: 'DATABASE_URL', valueFrom: env.secrets.databaseUrlArn },
          ...runtimeSecrets(env),
          { name: 'REDIS_PASSWORD', valueFrom: env.secrets.redisAuthTokenArn },
          {
            name: 'WHATSAPP_PUBLIC_PHONE_E164',
            valueFrom: env.parameters.whatsappPublicPhoneE164,
          },
        ],
        environment: [
          { name: 'NODE_ENV', value: 'production' },
          { name: 'UNITSYNC_ENV', value: env.key },
          { name: 'BASE_DOMAIN', value: env.api.baseDomain },
          { name: 'API_PUBLIC_BASE_URL', value: `https://${env.api.baseHost}` },
          { name: 'PLATFORM_ADMIN_ORIGIN', value: `https://${env.api.platformAdminHost}` },
          { name: 'MULTI_SOCIETY_HOSTING', value: 'true' },
          { name: 'DNS_PROVISIONING_ENABLED', value: 'false' },
          { name: 'AWS_REGION', value: env.region },
          { name: 'REDIS_HOST', value: env.redis.endpoint },
          { name: 'REDIS_PORT', value: String(env.redis.port) },
          { name: 'REDIS_TLS', value: 'true' },
          { name: 'REDIS_CA_CERT_PATH', value: '' },
          { name: 'PG_CA_CERT_PATH', value: '' },
          { name: 'MEDIA_BUCKET', value: env.storage.mediaBucket },
          { name: 'BULK_UPLOAD_UPLOADS_BUCKET', value: env.storage.uploadsBucket },
          { name: 'BULK_UPLOAD_REPORTS_BUCKET', value: env.storage.reportsBucket },
        ],
        healthCheck: {
          command: [
            'CMD-SHELL',
            `wget -q -O - http://localhost:${env.ecs.containerPort}/healthz || exit 1`,
          ],
          interval: 30,
          timeout: 5,
          retries: 3,
          startPeriod: 60,
        },
        logConfiguration: {
          logDriver: 'awslogs',
          options: {
            'awslogs-group': backendLogGroupName(env),
            'awslogs-region': env.region,
            'awslogs-stream-prefix': 'backend',
          },
        },
      },
    ],
  };
}

/** Render the complete one-shot Flyway deploy artifact. */
export function flywayTaskDefinition(
  env: EnvConfig,
  image: string,
): RegisterTaskDefinitionCommandInput {
  return {
    family: env.ecs.flywayTaskFamily,
    taskRoleArn: env.ecs.taskRoleArn,
    executionRoleArn: env.ecs.executionRoleArn,
    networkMode: 'awsvpc',
    requiresCompatibilities: ['FARGATE'],
    cpu: env.ecs.taskCpu,
    memory: env.ecs.taskMemory,
    containerDefinitions: [
      {
        name: env.ecs.flywayContainer,
        image,
        essential: true,
        command: [
          `-url=jdbc:postgresql://${env.rds.endpoint}:${env.rds.port}/${env.rds.database}?sslmode=require`,
          `-user=${env.rds.user}`,
          'migrate',
        ],
        secrets: [
          { name: 'FLYWAY_PASSWORD', valueFrom: `${env.rds.passwordSecretArn}:password::` },
        ],
        logConfiguration: {
          logDriver: 'awslogs',
          options: {
            'awslogs-group': flywayLogGroupName(env),
            'awslogs-region': env.region,
            'awslogs-stream-prefix': 'flyway',
          },
        },
      },
    ],
  };
}

const unique = (values: string[]): string[] => [...new Set(values)];
const isString = (value: string | undefined): value is string => value !== undefined;

function secretArn(valueFrom: string): string | null {
  if (!/^arn:[^:]+:secretsmanager:/.test(valueFrom)) return null;
  return valueFrom.split(':').slice(0, 7).join(':');
}

/** Fail before task placement when any committed valueFrom target is absent or inaccessible. */
export async function validateTaskDefinitionSecrets(
  clients: AwsClients,
  input: RegisterTaskDefinitionCommandInput,
): Promise<void> {
  const valueFroms = unique(
    (input.containerDefinitions ?? []).flatMap((container) => [
      ...(container.secrets ?? []).map((secret) => secret.valueFrom).filter(isString),
      ...(container.logConfiguration?.secretOptions ?? [])
        .map((secret) => secret.valueFrom)
        .filter(isString),
    ]),
  );
  const secretArns = unique(valueFroms.map(secretArn).filter((arn): arn is string => arn !== null));
  const parameters = valueFroms.filter(
    (ref) => ref.startsWith('/') || /^arn:[^:]+:ssm:/.test(ref),
  );
  const unsupported = valueFroms.filter((ref) => !secretArn(ref) && !parameters.includes(ref));
  if (unsupported.length > 0) {
    throw new Error(`Unsupported task-definition secret valueFrom target(s): ${unsupported.join(', ')}`);
  }

  const invalid: string[] = [];
  for (let index = 0; index < parameters.length; index += 10) {
    const batch = parameters.slice(index, index + 10);
    const result = await clients.ssm.send(
      new GetParametersCommand({ Names: batch, WithDecryption: false }),
    );
    invalid.push(...(result.InvalidParameters ?? []));
  }
  await Promise.all(
    secretArns.map(async (arn) => {
      try {
        const result = await clients.secrets.send(new DescribeSecretCommand({ SecretId: arn }));
        if (result.DeletedDate) invalid.push(`${arn} (scheduled for deletion)`);
      } catch (error) {
        invalid.push(`${arn} (${(error as Error).message})`);
      }
    }),
  );

  if (invalid.length > 0) {
    throw new Error(
      `Task-definition secret preflight failed for '${input.family ?? 'unknown family'}': ` +
        `missing or inaccessible target(s): ${invalid.join(', ')}`,
    );
  }
}

/** Register an already-rendered UCT-owned task-definition spec. */
export async function registerTaskDefinition(
  clients: AwsClients,
  input: RegisterTaskDefinitionCommandInput,
): Promise<string> {
  const registered = await clients.ecs.send(new RegisterTaskDefinitionCommand(input));
  const arn = registered.taskDefinition?.taskDefinitionArn;
  if (!arn)
    throw new Error(`register-task-definition returned no ARN for '${input.family ?? 'unknown family'}'`);
  return arn;
}

/** Outcome of the gated Flyway migration run. */
export interface MigrateResult {
  readonly taskArn: string;
  readonly exitCode: number | null;
  readonly stoppedReason?: string;
  readonly ok: boolean;
}

export interface PruneResult {
  readonly family: string;
  readonly kept: string[];
  readonly deregistered: string[];
}

export interface DeploymentProgress {
  readonly status: string;
  readonly rolloutState: string;
  readonly taskDef: string;
  readonly desired: number;
  readonly running: number;
  readonly pending: number;
}

export interface ServiceWaitProgress {
  readonly elapsedSeconds: number;
  readonly serviceTaskDef: string;
  readonly desired: number;
  readonly running: number;
  readonly pending: number;
  readonly stable: boolean;
  readonly expectedDeploymentGone: boolean;
  readonly deployments: DeploymentProgress[];
  readonly latestEvent?: string;
}

export interface WaitServiceStableOptions {
  readonly expectedTaskDefArn?: string;
  readonly maxWaitSeconds?: number;
  readonly intervalMs?: number;
  readonly onProgress?: (progress: ServiceWaitProgress) => void | Promise<void>;
}

/**
 * Run the Flyway migrator as a one-shot task and GATE on exit 0. Registers a
 * fresh migrate task-def revision at `migrateImage` first (RunTask cannot
 * override a container image — only command/env/cpu/memory — so the image MUST
 * be baked into a revision), then runs it with FLYWAY_URL + FLYWAY_USER env
 * overrides. FLYWAY_PASSWORD is already a task-def secret.
 */
export interface FlywayWaitOptions {
  /** Seconds to wait for the migrate task to stop (default 600). */
  readonly maxWaitSeconds?: number;
  /** Waiter poll floor in seconds (default SDK's 6; tests shrink it). */
  readonly minDelaySeconds?: number;
  /** Reuse the exact selected-image revision created by the Flyway info preflight. */
  readonly taskDefinitionArn?: string;
}

export async function runFlywayMigrate(
  clients: AwsClients,
  env: EnvConfig,
  migrateImage: string,
  wait: FlywayWaitOptions = {},
): Promise<MigrateResult> {
  return runFlywayTask(clients, env, migrateImage, wait);
}

export interface FlywayTaskResult extends MigrateResult {
  readonly taskDefinitionArn: string;
}

/** Run Flyway's authoritative read-only migration plan against the target DB. */
export async function runFlywayInfo(
  clients: AwsClients,
  env: EnvConfig,
  migrateImage: string,
  wait: FlywayWaitOptions = {},
): Promise<FlywayTaskResult> {
  const flywayUrl = `jdbc:postgresql://${env.rds.endpoint}:${env.rds.port}/${env.rds.database}?sslmode=require`;
  return runFlywayTask(clients, env, migrateImage, wait, [
    `-url=${flywayUrl}`,
    `-user=${env.rds.user}`,
    '-outputType=json',
    'info',
  ]);
}

async function runFlywayTask(
  clients: AwsClients,
  env: EnvConfig,
  migrateImage: string,
  wait: FlywayWaitOptions,
  command?: string[],
): Promise<FlywayTaskResult> {
  let revisionArn = wait.taskDefinitionArn;
  if (!revisionArn) {
    const taskDefinition = flywayTaskDefinition(env, migrateImage);
    await validateTaskDefinitionSecrets(clients, taskDefinition);
    revisionArn = await registerTaskDefinition(clients, taskDefinition);
  }

  const flywayUrl = `jdbc:postgresql://${env.rds.endpoint}:${env.rds.port}/${env.rds.database}?sslmode=require`;
  const environment: KeyValuePair[] = [
    { name: 'FLYWAY_URL', value: flywayUrl },
    { name: 'FLYWAY_USER', value: env.rds.user },
  ];
  const override: ContainerOverride = {
    name: env.ecs.flywayContainer,
    environment,
    ...(command ? { command } : {}),
  };

  const run = await clients.ecs.send(
    new RunTaskCommand({
      cluster: env.ecs.cluster,
      taskDefinition: revisionArn,
      launchType: 'FARGATE',
      networkConfiguration: {
        awsvpcConfiguration: {
          subnets: [...env.network.subnets],
          securityGroups: [...env.network.securityGroups],
          assignPublicIp: env.network.assignPublicIp,
        },
      },
      overrides: { containerOverrides: [override] },
      startedBy: command ? 'unitsync-deploy-info' : 'unitsync-deploy-migrate',
    }),
  );

  const taskArn = run.tasks?.[0]?.taskArn;
  if (!taskArn) {
    const reason = run.failures?.[0]?.reason ?? 'unknown';
    throw new Error(`Flyway run-task did not start: ${reason}`);
  }

  // waitUntilTasksStopped THROWS on timeout/failure (the "Until" variant). A
  // migration that overruns the window (slow migrate, stuck ECR pull) must be a
  // clean gate FAILURE, not an unhandled throw — so catch it and fall through to
  // the exitCode read (which treats a null/absent exitCode as a failure).
  try {
    await waitUntilTasksStopped(
      {
        client: clients.ecs,
        maxWaitTime: wait.maxWaitSeconds ?? 600,
        ...(wait.minDelaySeconds !== undefined ? { minDelay: wait.minDelaySeconds } : {}),
      },
      { cluster: env.ecs.cluster, tasks: [taskArn] },
    );
  } catch {
    return {
      taskDefinitionArn: revisionArn,
      taskArn,
      exitCode: null,
      stoppedReason: 'wait-for-stopped timed out or failed',
      ok: false,
    };
  }

  const desc = await clients.ecs.send(
    new DescribeTasksCommand({ cluster: env.ecs.cluster, tasks: [taskArn] }),
  );
  const container = desc.tasks?.[0]?.containers?.find((c) => c.name === env.ecs.flywayContainer);
  const exitCode = container?.exitCode ?? null;
  const stoppedReason = desc.tasks?.[0]?.stoppedReason;

  return {
    taskDefinitionArn: revisionArn,
    taskArn,
    exitCode,
    ...(stoppedReason !== undefined ? { stoppedReason } : {}),
    // null exitCode (image-pull failure / never ran) is a FAILURE, not a pass.
    ok: exitCode === 0,
  };
}

/**
 * Roll the service to a new task-def revision with the deployment circuit
 * breaker enabled (auto-rollback on the ALB /healthz health check).
 * NOTE: the circuit breaker is set here every deploy; infra should also declare
 * it on the service to durably own it (INFRA-GAP handoff).
 */
export async function rollService(
  clients: AwsClients,
  env: EnvConfig,
  taskDefArn: string,
): Promise<void> {
  await clients.ecs.send(
    new UpdateServiceCommand({
      cluster: env.ecs.cluster,
      service: env.ecs.service,
      taskDefinition: taskDefArn,
      deploymentConfiguration: {
        deploymentCircuitBreaker: { enable: true, rollback: true },
        maximumPercent: 200,
        minimumHealthyPercent: 100,
      },
    }),
  );
}

/**
 * Wait for the service to converge. Unlike the generic SDK waiter, this emits
 * progress and can return early once the expected deployment has disappeared
 * (for example, after the circuit breaker rolls back to the prior revision).
 */
export async function waitServiceStable(
  clients: AwsClients,
  env: EnvConfig,
  options: WaitServiceStableOptions = {},
): Promise<ServiceWaitProgress> {
  const startedAt = Date.now();
  const maxWaitMs = (options.maxWaitSeconds ?? 900) * 1000;
  const intervalMs = options.intervalMs ?? 15_000;
  // DescribeServices can lag the just-issued UpdateService: on the very first
  // polls the new PRIMARY deployment may not be visible yet, which would make
  // "expected deployment gone" fire seconds into a healthy roll. Only honor it
  // after the expected deployment has been SEEN at least once.
  let expectedSeen = false;

  for (;;) {
    const progress = await serviceWaitProgress(
      clients,
      env,
      startedAt,
      options.expectedTaskDefArn,
    );
    try {
      await options.onProgress?.(progress);
    } catch {
      // Progress reporting is cosmetic (spinner text, checkpoint log lines).
      // A throw here must never decide the deploy outcome.
    }

    // "Seen" = the expected deployment is visible, or the service's desired
    // task-def is already the expected one (UpdateService has taken effect).
    if (
      !options.expectedTaskDefArn ||
      progress.deployments.some((d) => d.taskDef === options.expectedTaskDefArn) ||
      progress.serviceTaskDef === options.expectedTaskDefArn
    ) {
      expectedSeen = true;
    }
    // A `stable` snapshot only ends the watch if the single settled deployment
    // is actually ON the expected revision (or no expectation was given).
    // Two stale-read shapes must not end the watch early:
    //   - the whole snapshot is pre-deploy (desired AND deployment still old);
    //   - the desired task-def already shows the new revision (UpdateService
    //     sets it immediately) while `deployments` still lags with a single
    //     COMPLETED PRIMARY on the OLD revision — the desired field alone
    //     proves nothing about what is serving.
    // So gate on the DEPLOYMENT's task definition, the same signal
    // rolloutSettledOn uses. Stability on a different revision ends the watch
    // only through the gone-after-seen path below (a real breaker rollback).
    const stableOnExpected =
      progress.stable &&
      (!options.expectedTaskDefArn ||
        (progress.serviceTaskDef === options.expectedTaskDefArn &&
          progress.deployments[0]?.taskDef === options.expectedTaskDefArn));
    if (stableOnExpected || (progress.expectedDeploymentGone && expectedSeen)) return progress;
    if (Date.now() - startedAt >= maxWaitMs) {
      throw new Error(`ECS service did not stabilise within ${Math.round(maxWaitMs / 1000)}s`);
    }

    await sleep(intervalMs);
  }
}

/**
 * Whether the service has actually SETTLED on `taskDefArn`: a single PRIMARY
 * deployment on that revision, counts matched, rollout completed. Unlike
 * `liveTaskDef` (which reads `service.taskDefinition` — the DESIRED config that
 * UpdateService sets immediately), this cannot report success while old tasks
 * are still serving and the rollout is unconverged.
 */
export async function rolloutSettledOn(
  clients: AwsClients,
  env: EnvConfig,
  taskDefArn: string,
): Promise<boolean> {
  const progress = await serviceWaitProgress(clients, env, Date.now(), taskDefArn);
  return (
    progress.stable &&
    progress.serviceTaskDef === taskDefArn &&
    progress.deployments.length === 1 &&
    progress.deployments[0]?.taskDef === taskDefArn
  );
}

/**
 * Refuse to start a deploy while another rollout is in flight (UCT-11), and
 * return the service's current task-def from the SAME snapshot so the caller's
 * pre-deploy capture cannot describe a different state than the clearance.
 * The breaker/arbiter logic in deployBackend assumes a single actor: two
 * interleaved UpdateService calls make "which revision rolled back?"
 * unanswerable. In flight = more than one deployment, OR a sole deployment
 * still IN_PROGRESS (e.g. the tail of a breaker rollback) — a deploy started
 * then would capture a still-converging revision as its revert target.
 * A sole COMPLETED (or rolloutState-less) deployment passes even with
 * mismatched counts: deploying a fix over a crash-looping revision is
 * legitimate operator action. The manual `uct rollback` escape hatch
 * deliberately does NOT use this guard.
 */
export async function assertNoRolloutInFlight(
  clients: AwsClients,
  env: EnvConfig,
): Promise<string> {
  const desc = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: env.ecs.cluster, services: [env.ecs.service] }),
  );
  const svc = desc.services?.[0];
  if (!svc?.taskDefinition) {
    throw new Error(`Could not read service '${env.ecs.service}' for the in-flight check`);
  }
  const deployments = svc.deployments ?? [];
  const soleInProgress =
    deployments.length === 1 && deployments[0]?.rolloutState === 'IN_PROGRESS';
  if (deployments.length > 1 || soleInProgress) {
    const summary = deployments
      .map(
        (d) =>
          `${d.status ?? '?'}:${(d.taskDefinition ?? '?').split('/').pop() ?? '?'}` +
          `/${d.rolloutState ?? '?'}`,
      )
      .join(', ');
    throw new Error(
      `A rollout is already in flight on '${env.ecs.service}' (${summary}). ` +
        `Refusing to start a concurrent deploy — wait for it to settle ('uct status') ` +
        `or intervene with 'uct rollback'.`,
    );
  }
  return svc.taskDefinition;
}

/** The task-def ARN the service is currently running. */
export async function liveTaskDef(clients: AwsClients, env: EnvConfig): Promise<string> {
  const desc = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: env.ecs.cluster, services: [env.ecs.service] }),
  );
  const td = desc.services?.[0]?.taskDefinition;
  if (!td) throw new Error(`Could not read live task-def for service '${env.ecs.service}'`);
  return td;
}

/** The backend container image ref from the service's currently live task-def. */
export async function liveBackendImage(clients: AwsClients, env: EnvConfig): Promise<string> {
  const taskDef = await liveTaskDef(clients, env);
  const described = await clients.ecs.send(
    new DescribeTaskDefinitionCommand({ taskDefinition: taskDef }),
  );
  const image = described.taskDefinition?.containerDefinitions?.find(
    (c) => c.name === env.ecs.backendContainer,
  )?.image;
  if (!image) throw new Error(`Could not read backend image from task-def '${taskDef}'`);
  return image;
}

async function serviceWaitProgress(
  clients: AwsClients,
  env: EnvConfig,
  startedAt: number,
  expectedTaskDefArn?: string,
): Promise<ServiceWaitProgress> {
  const svc = await describeService(clients, env);
  const deployments = (svc.deployments ?? []).map(deploymentProgress);
  const primary = deployments.find((d) => d.status === 'PRIMARY');
  const serviceTaskDef = currentServiceTaskDef(svc, primary);

  return {
    elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
    serviceTaskDef,
    desired: svc.desiredCount ?? 0,
    running: svc.runningCount ?? 0,
    pending: svc.pendingCount ?? 0,
    stable: serviceIsStable(svc, deployments, primary),
    expectedDeploymentGone: expectedDeploymentGone(expectedTaskDefArn, serviceTaskDef, deployments),
    deployments,
    ...latestServiceEvent(svc),
  };
}

async function describeService(clients: AwsClients, env: EnvConfig): Promise<Service> {
  const desc = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: env.ecs.cluster, services: [env.ecs.service] }),
  );
  const svc = desc.services?.[0];
  if (!svc) throw new Error(`Service '${env.ecs.service}' not found`);
  return svc;
}

function deploymentProgress(deployment: Deployment): DeploymentProgress {
  return {
    status: deployment.status ?? 'UNKNOWN',
    rolloutState: deployment.rolloutState ?? 'UNKNOWN',
    taskDef: deployment.taskDefinition ?? '(none)',
    desired: deployment.desiredCount ?? 0,
    running: deployment.runningCount ?? 0,
    pending: deployment.pendingCount ?? 0,
  };
}

function currentServiceTaskDef(svc: Service, primary: DeploymentProgress | undefined): string {
  return svc.taskDefinition ?? primary?.taskDef ?? '(none)';
}

function serviceIsStable(
  svc: Service,
  deployments: readonly DeploymentProgress[],
  primary: DeploymentProgress | undefined,
): boolean {
  return (
    deployments.length === 1 &&
    (svc.runningCount ?? 0) === (svc.desiredCount ?? 0) &&
    (primary?.rolloutState === 'COMPLETED' || primary?.rolloutState === 'UNKNOWN')
  );
}

function expectedDeploymentGone(
  expectedTaskDefArn: string | undefined,
  serviceTaskDef: string,
  deployments: readonly DeploymentProgress[],
): boolean {
  return Boolean(expectedTaskDefArn) &&
    !expectedDeploymentPresent(expectedTaskDefArn, deployments) &&
    serviceTaskDef !== expectedTaskDefArn;
}

function expectedDeploymentPresent(
  expectedTaskDefArn: string | undefined,
  deployments: readonly DeploymentProgress[],
): boolean {
  return expectedTaskDefArn ? deployments.some((d) => d.taskDef === expectedTaskDefArn) : true;
}

function latestServiceEvent(svc: Service): { readonly latestEvent?: string } {
  return svc.events?.[0]?.message ? { latestEvent: svc.events[0].message } : {};
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The `family:revision` segment of a task-def ARN (for exact-family matching). */
function familyOf(arn: string): string {
  const tail = arn.slice(arn.lastIndexOf('/') + 1); // family:revision
  return tail.slice(0, tail.lastIndexOf(':'));
}

/**
 * The ACTIVE backend revision immediately BEFORE `afterArn` in the family's
 * revision order — i.e. the one that was live before `afterArn`. Used to revert
 * a deploy whose post-roll smoke failed (the circuit breaker only reacts to the
 * ALB /healthz check, so a broken /readyz needs an explicit revert).
 *
 * Correctness (from the adversarial review): DESC lists newest-first and
 * `familyPrefix` is a PREFIX match, so we (a) filter to the EXACT family (a
 * `…-reg-011` / `…-canary` sibling must not bleed in) and (b) take the element
 * AFTER `afterArn` in that list — NOT merely "the first that isn't afterArn"
 * (which returns a NEWER revision when `afterArn` is not the newest, e.g. after
 * a circuit-breaker rollback left a newer ACTIVE revision behind).
 * Returns null if there is no prior revision.
 */
export async function previousBackendRevision(
  clients: AwsClients,
  env: EnvConfig,
  afterArn: string,
): Promise<string | null> {
  const arns = await listActiveFamilyArns(clients, env.ecs.backendTaskFamily);
  const idx = arns.indexOf(afterArn);
  if (idx === -1) {
    // afterArn not in the ACTIVE list — can't reason about "before" it safely.
    return null;
  }
  return arns[idx + 1] ?? null; // the next-older revision, or none
}

export interface RevisionRow {
  readonly arn: string;
  readonly revision: number;
  readonly isLive: boolean;
  readonly imageSha: string | null;
  readonly registeredAt: string | null; // ISO string, or null if the describe failed
}

/**
 * The ACTIVE backend revisions as rows for the rollback picker: newest-first,
 * the live one flagged, each enriched with its image sha + registeredAt via one
 * DescribeTaskDefinition. A per-revision describe failure degrades THAT row
 * (sha/age null) rather than aborting the whole list — the operator can still
 * pick by revision number.
 */
export async function activeBackendRevisions(
  clients: AwsClients,
  env: EnvConfig,
): Promise<RevisionRow[]> {
  const [arns, live] = await Promise.all([
    listActiveFamilyArns(clients, env.ecs.backendTaskFamily),
    liveTaskDef(clients, env),
  ]);
  return Promise.all(
    arns.map(async (arn): Promise<RevisionRow> => {
      const revision = Number(arn.slice(arn.lastIndexOf(':') + 1)) || 0;
      const base = { arn, revision, isLive: arn === live };
      try {
        const described = await clients.ecs.send(
          new DescribeTaskDefinitionCommand({ taskDefinition: arn }),
        );
        const td = described.taskDefinition;
        const image = td?.containerDefinitions?.find(
          (c) => c.name === env.ecs.backendContainer,
        )?.image;
        const tag = image?.split(':').pop() ?? '';
        return {
          ...base,
          imageSha: deployTagSha(tag),
          registeredAt: td?.registeredAt ? new Date(td.registeredAt).toISOString() : null,
        };
      } catch {
        return { ...base, imageSha: null, registeredAt: null };
      }
    }),
  );
}

/** All ACTIVE revisions of the EXACT family, newest first, fully paginated. */
async function listActiveFamilyArns(clients: AwsClients, family: string): Promise<string[]> {
  const arns: string[] = [];
  let nextToken: string | undefined;
  do {
    const list = await clients.ecs.send(
      new ListTaskDefinitionsCommand({
        familyPrefix: family,
        status: 'ACTIVE',
        sort: 'DESC',
        maxResults: 100,
        ...(nextToken ? { nextToken } : {}),
      }),
    );
    arns.push(...(list.taskDefinitionArns ?? []).filter((a) => familyOf(a) === family));
    nextToken = list.nextToken;
  } while (nextToken);
  return arns;
}

/** Deregister ACTIVE task-definition revisions older than the newest `keep`. */
export function selectStaleTaskDefinitions(
  arnsNewestFirst: readonly string[],
  keep: number,
): { kept: string[]; stale: string[] } {
  if (!Number.isInteger(keep) || keep < 2) {
    throw new Error(`keep must be an integer >= 2; got ${keep}`);
  }
  return {
    kept: arnsNewestFirst.slice(0, keep),
    stale: arnsNewestFirst.slice(keep),
  };
}


export interface FamilyPrunePlan {
  readonly family: string;
  readonly kept: string[];
  readonly wouldDeregister: string[];
}

/** The pure kept/doomed partition shared by the preview AND the real prune —
 * one implementation, so `--dry-run` can never lie about what prune does. */
function planFamilyPrune(
  family: string,
  arnsNewestFirst: readonly string[],
  keep: number,
  protectedArns: readonly string[],
): FamilyPrunePlan {
  const { kept, stale } = selectStaleTaskDefinitions(arnsNewestFirst, keep);
  const guarded = new Set(protectedArns);
  return {
    family,
    kept: [...kept, ...stale.filter((a) => guarded.has(a))],
    wouldDeregister: stale.filter((a) => !guarded.has(a)),
  };
}

/**
 * What a prune WOULD deregister, per family, without touching anything.
 * This is BOTH the `--dry-run` preview and the plan the real prune executes —
 * the family list and live-revision protection live only here.
 */
export async function pruneCandidates(
  clients: AwsClients,
  env: EnvConfig,
  keep: number,
): Promise<FamilyPrunePlan[]> {
  const live = await liveTaskDef(clients, env);
  const plan = async (family: string, protectedArns: readonly string[]) =>
    planFamilyPrune(family, await listActiveFamilyArns(clients, family), keep, protectedArns);
  return Promise.all([
    plan(env.ecs.backendTaskFamily, [live]),
    plan(env.ecs.flywayTaskFamily, []),
  ]);
}

/**
 * Prune both UnitSync backend task-definition families by EXECUTING the same
 * plan `pruneCandidates` previews (compute-then-execute — no second copy of
 * the protection policy). The revision the service is CURRENTLY on is never
 * deregistered, even when it has fallen outside the keep window (e.g. an
 * operator prune while the service sits on an old revision after a breaker
 * rollback) — deregistering it would make it impossible to re-point the
 * service back to it.
 */
export async function pruneDeployTaskDefinitions(
  clients: AwsClients,
  env: EnvConfig,
  keep: number,
): Promise<PruneResult[]> {
  const plans = await pruneCandidates(clients, env, keep);
  const results: PruneResult[] = [];
  for (const plan of plans) {
    const deregistered: string[] = [];
    for (const arn of plan.wouldDeregister) {
      await clients.ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition: arn }));
      deregistered.push(arn);
    }
    results.push({ family: plan.family, kept: plan.kept, deregistered });
  }
  return results;
}

/**
 * Deregister EXACTLY the given ARNs (the operator's picker selection), grouped
 * per family into PruneResult for the audit. Defense in depth: the revision the
 * service is currently on is NEVER deregistered even if passed — re-pointing to
 * it must stay possible. `kept` is left empty here (the picker owns the keep
 * decision, not a keep-window); the audit reads `deregistered`.
 */
export async function deregisterTaskDefinitions(
  clients: AwsClients,
  env: EnvConfig,
  arns: string[],
): Promise<PruneResult[]> {
  const live = await liveTaskDef(clients, env);
  const families = [env.ecs.backendTaskFamily, env.ecs.flywayTaskFamily];
  const results: PruneResult[] = [];
  for (const family of families) {
    const deregistered: string[] = [];
    for (const arn of arns) {
      if (familyOf(arn) !== family || arn === live) continue; // wrong family, or protected live
      await clients.ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition: arn }));
      deregistered.push(arn);
    }
    results.push({ family, kept: [], deregistered });
  }
  return results;
}

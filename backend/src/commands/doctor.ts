/**
 * File: backend/src/commands/doctor.ts
 * Purpose: Read-only preflight report — credentials first, then parallel remaining
 *   checks. Shared by CLI (full DoctorReport) and web (NDJSON stream).
 * Consumers: cli/src/commands/doctor.ts
 * Feature: UnitSync deploy control tower — doctor/preflight.
 */

import type { AwsClients } from '../aws/clients.js';
import { backendLogGroupName, type EnvConfig } from '../config/environments.js';
import { assertAccount } from '../aws/clients.js';
import { ecrLogin } from '../aws/ecr.js';
import { targetGroupHealthCheckPath } from '../aws/alb.js';
import { serviceStatus, rdsStatus, secretReachable } from '../aws/status.js';
import { logGroupExists } from '../aws/logs.js';
import { smoke } from '../aws/health.js';

export interface DoctorCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface DoctorReport {
  readonly env: string;
  readonly ok: boolean;
  readonly checks: readonly DoctorCheck[];
}

export type DoctorStreamEvent =
  | { readonly type: 'check'; readonly name: string; readonly ok: boolean; readonly detail: string }
  | { readonly type: 'done'; readonly ok: boolean; readonly env: string; readonly error?: string };

/** Stable checklist order for UI pending rows (arrival order after credentials may vary). */
export const DOCTOR_CHECK_NAMES = [
  'credentials',
  'ecr',
  'service',
  'circuit-breaker',
  'alb-healthcheck',
  'rds',
  'secret',
  'log-group',
  'http:healthz',
  'http:readyz',
] as const;

export type DoctorDeps = { smokeFn?: typeof smoke };

/** Stream preflight events: credentials first; on failure stop; else remaining in parallel. */
export async function* streamDoctorChecks(
  clients: AwsClients,
  env: EnvConfig,
  deps: DoctorDeps = {},
): AsyncGenerator<DoctorStreamEvent> {
  const credentials = await checkCredentials(clients, env);
  yield { type: 'check', ...credentials };
  if (!credentials.ok) {
    yield { type: 'done', ok: false, env: env.key };
    return;
  }

  const checks: DoctorCheck[] = [credentials];
  const batches = [
    settleBatch('ecr', () => checkEcr(clients, env)),
    settleBatch('service', () => checkService(clients, env)),
    settleBatch('alb-healthcheck', () => checkAlb(clients, env)),
    settleBatch('rds', () => checkRds(clients, env)),
    settleBatch('secret', () => checkSecret(clients, env)),
    settleBatch('log-group', () => checkLogGroup(clients, env)),
    settleBatch('http:healthz', () => checkHttp(env, deps)),
  ];

  for await (const batch of yieldAsCompleted(batches)) {
    for (const check of batch) {
      checks.push(check);
      yield { type: 'check', ...check };
    }
  }

  yield { type: 'done', ok: checks.every((check) => check.ok), env: env.key };
}

/** Run every preflight check and return the shared CLI/web read model. */
export async function fetchDoctorReport(
  clients: AwsClients,
  env: EnvConfig,
  deps: DoctorDeps = {},
): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  let ok = false;
  for await (const event of streamDoctorChecks(clients, env, deps)) {
    if (event.type === 'check') checks.push({ name: event.name, ok: event.ok, detail: event.detail });
    else ok = event.ok;
  }
  return { env: env.key, ok, checks };
}

function firstLine(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0] ?? fallback;
}

async function settleBatch(
  fallbackName: string,
  run: () => Promise<DoctorCheck[]>,
): Promise<DoctorCheck[]> {
  try {
    return await run();
  } catch (error) {
    return [{ name: fallbackName, ok: false, detail: firstLine(error, 'check failed') }];
  }
}

async function* yieldAsCompleted<T>(promises: readonly Promise<T>[]): AsyncGenerator<T> {
  const pending = new Set(promises);
  while (pending.size > 0) {
    const winner = await Promise.race(
      [...pending].map((promise) => promise.then((value) => ({ promise, value }))),
    );
    pending.delete(winner.promise);
    yield winner.value;
  }
}

async function checkCredentials(clients: AwsClients, env: EnvConfig): Promise<DoctorCheck> {
  try {
    await assertAccount(clients, env);
    return { name: 'credentials', ok: true, detail: `account ${env.accountId} via ${env.profile}` };
  } catch (e) {
    return { name: 'credentials', ok: false, detail: firstLine(e, 'not logged in') };
  }
}

async function checkEcr(clients: AwsClients, env: EnvConfig): Promise<DoctorCheck[]> {
  try {
    await ecrLogin(clients, env);
    return [{ name: 'ecr', ok: true, detail: 'authorization token obtained' }];
  } catch (e) {
    return [{ name: 'ecr', ok: false, detail: firstLine(e, 'GetAuthorizationToken failed') }];
  }
}

async function checkService(clients: AwsClients, env: EnvConfig): Promise<DoctorCheck[]> {
  try {
    const svc = await serviceStatus(clients, env);
    return [
      {
        name: 'service',
        ok: svc.running === svc.desired,
        detail: `${svc.running}/${svc.desired} running · rollout ${svc.rollout}`,
      },
      {
        name: 'circuit-breaker',
        ok: svc.circuitBreakerEnabled,
        detail: svc.circuitBreakerEnabled
          ? 'enabled on service'
          : 'DISABLED — deploy sets it per-roll (INFRA-GAP)',
      },
    ];
  } catch (e) {
    const detail = firstLine(e, 'service check failed');
    return [
      { name: 'service', ok: false, detail },
      { name: 'circuit-breaker', ok: false, detail: 'skipped — service describe failed' },
    ];
  }
}

async function checkAlb(clients: AwsClients, env: EnvConfig): Promise<DoctorCheck[]> {
  try {
    const path = await targetGroupHealthCheckPath(clients, env);
    const healthy = path === '/healthz';
    return [
      {
        name: 'alb-healthcheck',
        ok: healthy,
        detail: healthy
          ? 'path is /healthz (circuit breaker can detect bad deploys)'
          : `path is '${path ?? '(unset)'}' — NOT /healthz; the circuit breaker may not detect a bad deploy`,
      },
    ];
  } catch (e) {
    return [{ name: 'alb-healthcheck', ok: false, detail: `could not read target group: ${firstLine(e, 'unknown')}` }];
  }
}

async function checkRds(clients: AwsClients, env: EnvConfig): Promise<DoctorCheck[]> {
  try {
    const rds = await rdsStatus(clients, env);
    return [{ name: 'rds', ok: rds.status === 'available', detail: `${env.rds.instanceId} → ${rds.status}` }];
  } catch (e) {
    return [{ name: 'rds', ok: false, detail: firstLine(e, 'rds check failed') }];
  }
}

async function checkSecret(clients: AwsClients, env: EnvConfig): Promise<DoctorCheck[]> {
  try {
    return [{ name: 'secret', ok: await secretReachable(clients, env), detail: env.secrets.runtimeArn }];
  } catch (e) {
    return [{ name: 'secret', ok: false, detail: firstLine(e, 'secret check failed') }];
  }
}

async function checkLogGroup(clients: AwsClients, env: EnvConfig): Promise<DoctorCheck[]> {
  try {
    return [{ name: 'log-group', ok: await logGroupExists(clients, env), detail: backendLogGroupName(env) }];
  } catch (e) {
    return [{ name: 'log-group', ok: false, detail: firstLine(e, 'log group check failed') }];
  }
}

async function checkHttp(env: EnvConfig, deps: DoctorDeps): Promise<DoctorCheck[]> {
  try {
    const health = await (deps.smokeFn ?? smoke)(env);
    return health.results.map((result) => ({
      name: `http:${result.path}`,
      ok: result.ok,
      detail: `${result.status}`,
    }));
  } catch (e) {
    const detail = firstLine(e, 'http check failed');
    return [
      { name: 'http:healthz', ok: false, detail },
      { name: 'http:readyz', ok: false, detail },
    ];
  }
}

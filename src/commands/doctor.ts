/**
 * File: src/commands/doctor.ts
 * Purpose: Read-only preflight report — every check an operator wants before a
 *   deploy: credentials/account, ECR reachability, service health, RDS, secret,
 *   the ALB target-group health-check path (the circuit breaker's trigger), and
 *   HTTP health. Absorbs + extends aws-ops.sh `doctor`. Always completes and
 *   prints a per-category report; never throws mid-report.
 * Consumers: index.ts (interactive menu + `doctor` command), ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — doctor/preflight.
 */

import * as p from '@clack/prompts';
import type { AwsClients } from '../aws/clients.js';
import { backendLogGroupName, type EnvConfig } from '../config/environments.js';
import { assertAccount } from '../aws/clients.js';
import { ecrLogin } from '../aws/ecr.js';
import { targetGroupHealthCheckPath } from '../aws/alb.js';
import { serviceStatus, rdsStatus, secretReachable } from '../aws/status.js';
import { logGroupExists } from '../aws/logs.js';
import { smoke } from '../aws/health.js';
import { glyph, c } from '../ui/theme.js';

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** Run every preflight check and print a categorised report (or JSON). */
export async function runDoctor(
  clients: AwsClients,
  env: EnvConfig,
  json = false,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<void> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  // 1. Credentials + account
  try {
    await assertAccount(clients, env);
    add('credentials', true, `account ${env.accountId} via ${env.profile}`);
  } catch (e) {
    add('credentials', false, (e as Error).message.split('\n')[0] ?? 'not logged in');
  }

  // 2. ECR reachability (can we get a push token?). The credentials are
  // discarded — this only proves the role can obtain them.
  try {
    await ecrLogin(clients, env);
    add('ecr', true, 'authorization token obtained');
  } catch (e) {
    // ecrLogin can also fail on a missing/malformed token — report the real
    // cause, not a blanket IAM guess.
    add('ecr', false, (e as Error).message.split('\n')[0] ?? 'GetAuthorizationToken failed');
  }

  // 3. Service
  try {
    const svc = await serviceStatus(clients, env);
    add('service', svc.running === svc.desired, `${svc.running}/${svc.desired} running · rollout ${svc.rollout}`);
    add(
      'circuit-breaker',
      svc.circuitBreakerEnabled,
      svc.circuitBreakerEnabled ? 'enabled on service' : 'DISABLED — deploy sets it per-roll (INFRA-GAP)',
    );
  } catch (e) {
    add('service', false, (e as Error).message);
  }

  // 4. ALB target-group health-check path — the circuit breaker's trigger.
  try {
    const path = await targetGroupHealthCheckPath(clients, env);
    const healthy = path === '/healthz';
    add(
      'alb-healthcheck',
      healthy,
      healthy
        ? `path is /healthz (circuit breaker can detect bad deploys)`
        : `path is '${path ?? '(unset)'}' — NOT /healthz; the circuit breaker may not detect a bad deploy`,
    );
  } catch (e) {
    add('alb-healthcheck', false, `could not read target group: ${(e as Error).message}`);
  }

  // 5. RDS
  try {
    const rds = await rdsStatus(clients, env);
    add('rds', rds.status === 'available', `${env.rds.instanceId} → ${rds.status}`);
  } catch (e) {
    add('rds', false, (e as Error).message);
  }

  // 6. Secret + log group
  add('secret', await secretReachable(clients, env), env.secrets.runtimeArn);
  add('log-group', await logGroupExists(clients, env), backendLogGroupName(env));

  // 7. HTTP health
  const health = await (deps.smokeFn ?? smoke)(env);
  for (const r of health.results) add(`http:${r.path}`, r.ok, `${r.status}`);

  const failed = checks.filter((ch) => !ch.ok).length;
  if (json) {
    process.stdout.write(`${JSON.stringify({ env: env.key, ok: failed === 0, checks })}\n`);
    return;
  }
  const body = checks
    .map((ch) => `${ch.ok ? glyph.ok : glyph.err} ${c.bold(ch.name.padEnd(16))} ${c.dim(ch.detail)}`)
    .join('\n');
  p.note(body, `Doctor — ${env.label}`);
  if (failed === 0) p.log.success('All preflight checks passed.');
  else p.log.warn(`${failed} check(s) need attention — see above.`);
}

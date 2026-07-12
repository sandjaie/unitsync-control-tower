/**
 * File: cli/src/ui/dashboard/snapshot-diff.ts
 * Purpose: Pure logic for the live status dashboard — diff two consecutive
 *   StatusSnapshots into flash kinds, derive event-log entries for observed
 *   transitions, and advance the inferred rollout stage tracker
 *   (register/roll/verify/smoke/prune) from read-only AWS state. No Ink, no
 *   AWS, no timers: all dashboard decision logic is HERE and unit-tested;
 *   the render layer stays thin (UCT-12 — tests never render ANSI).
 * Consumers: cli/src/commands/artifact-rows.ts, cli/src/commands/rollback.ts, cli/src/commands/status.ts, cli/src/ui/dashboard/DashboardBody.tsx, cli/src/ui/dashboard/use-dashboard-poll.ts
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import type { StatusSnapshot } from '../../commands/status.js';
import { shortArn, countsConverged, rdsAvailable, taskHealthy } from '../format.js';

type FlashKind = 'good' | 'bad' | 'identity';

/** Keyed by field: 'service.status' | 'service.counts' | 'service.rollout' |
 * 'service.taskDef' | 'image' | 'breaker' | 'rds' | `task:${arn}` |
 * `http:${path}` | `frontend:${key}`. */
export type ChangedFields = Map<string, FlashKind>;

const counts = (s: StatusSnapshot) => `${s.service.running}/${s.service.desired}`;

export function diffSnapshots(prev: StatusSnapshot, next: StatusSnapshot): ChangedFields {
  const changed: ChangedFields = new Map();
  diffServiceFields(changed, prev, next);
  diffTaskFields(changed, prev, next);
  diffHttpFields(changed, prev, next);
  diffFrontendFields(changed, prev, next);
  return changed;
}

export interface DashboardEvent {
  readonly at: string;
  readonly text: string;
  readonly kind: 'good' | 'warn' | 'info';
}

/** Human event-log entries for transitions between two polls, newest-first
 * ordering is the caller's concern; entries are stamped with next.fetchedAt. */
export function deriveEvents(prev: StatusSnapshot, next: StatusSnapshot): DashboardEvent[] {
  const at = next.fetchedAt;
  return [
    ...serviceEvents(prev, next, at),
    ...taskEvents(prev, next, at),
    ...httpEvents(prev, next, at),
    ...infrastructureEvents(prev, next, at),
  ];
}

function diffServiceFields(changed: ChangedFields, prev: StatusSnapshot, next: StatusSnapshot): void {
  if (prev.service.status !== next.service.status) {
    changed.set('service.status', next.service.status === 'ACTIVE' ? 'good' : 'bad');
  }
  if (counts(prev) !== counts(next)) {
    changed.set('service.counts', countsConverged(next.service) ? 'good' : 'bad');
  }
  if (prev.service.rollout !== next.service.rollout) {
    changed.set('service.rollout', rolloutFlash(next.service.rollout));
  }
  if (prev.service.taskDef !== next.service.taskDef) changed.set('service.taskDef', 'identity');
  if (imageIdentity(prev) !== imageIdentity(next)) changed.set('image', 'identity');
  if (prev.service.circuitBreakerEnabled !== next.service.circuitBreakerEnabled) {
    changed.set('breaker', next.service.circuitBreakerEnabled ? 'good' : 'bad');
  }
  if (prev.rds.status !== next.rds.status) {
    changed.set('rds', next.rds.status === 'available' ? 'good' : 'bad');
  }
}

function rolloutFlash(rollout: StatusSnapshot['service']['rollout']): FlashKind {
  if (rollout === 'COMPLETED') return 'good';
  if (rollout === 'FAILED') return 'bad';
  return 'identity';
}

function diffTaskFields(changed: ChangedFields, prev: StatusSnapshot, next: StatusSnapshot): void {
  const prevTasks = new Map(prev.tasks.map((t) => [t.taskArn, t]));
  const nextTasks = new Map(next.tasks.map((t) => [t.taskArn, t]));
  for (const [arn, task] of nextTasks) {
    const before = prevTasks.get(arn);
    if (!before) changed.set(`task:${arn}`, 'good');
    else if (before.health !== task.health || before.lastStatus !== task.lastStatus) {
      changed.set(`task:${arn}`, task.health === 'HEALTHY' ? 'good' : 'bad');
    }
  }
  for (const arn of prevTasks.keys()) {
    if (!nextTasks.has(arn)) changed.set(`task:${arn}`, 'bad');
  }
}

function diffHttpFields(changed: ChangedFields, prev: StatusSnapshot, next: StatusSnapshot): void {
  const prevHttp = new Map(prev.health.results.map((r) => [r.path, r]));
  for (const result of next.health.results) {
    const before = prevHttp.get(result.path);
    if (before && (before.ok !== result.ok || before.status !== result.status)) {
      changed.set(`http:${result.path}`, result.ok ? 'good' : 'bad');
    }
  }
}

function diffFrontendFields(changed: ChangedFields, prev: StatusSnapshot, next: StatusSnapshot): void {
  // Frontend identity is informational: a version change flashes 'identity'
  // (never good/bad; a deploy is neither a health improvement nor a failure).
  const prevFe = new Map(prev.frontends.map((f) => [f.key, f]));
  for (const f of next.frontends) {
    const before = prevFe.get(f.key);
    if (before && before.version !== f.version) changed.set(`frontend:${f.key}`, 'identity');
  }
}

function serviceEvents(prev: StatusSnapshot, next: StatusSnapshot, at: string): DashboardEvent[] {
  const events: DashboardEvent[] = [];
  const push = (text: string, kind: DashboardEvent['kind']) => events.push({ at, text, kind });

  if (prev.service.rollout !== next.service.rollout) {
    push(`rollout → ${next.service.rollout}`, next.service.rollout === 'COMPLETED' ? 'good' : 'warn');
  }
  if (prev.service.taskDef !== next.service.taskDef) {
    push(`taskDef → ${shortArn(next.service.taskDef)}`, 'info');
  }
  if (imageIdentity(prev) !== imageIdentity(next)) {
    push(`image → ${next.image?.tag ?? next.image?.digest ?? next.image?.ref ?? '(unknown)'}`, 'info');
  }
  if (counts(prev) !== counts(next)) {
    push(
      `running ${counts(prev)} → ${counts(next)}`,
      countsConverged(next.service) ? 'good' : 'info',
    );
  }
  return events;
}

function taskEvents(prev: StatusSnapshot, next: StatusSnapshot, at: string): DashboardEvent[] {
  const events: DashboardEvent[] = [];
  const push = (text: string, kind: DashboardEvent['kind']) => events.push({ at, text, kind });
  const prevTasks = new Map(prev.tasks.map((t) => [t.taskArn, t]));
  const nextTasks = new Map(next.tasks.map((t) => [t.taskArn, t]));
  for (const [arn, task] of nextTasks) {
    const before = prevTasks.get(arn);
    if (!before) {
      push(`new task ${task.lastStatus}/${task.health}`, task.health === 'HEALTHY' ? 'good' : 'info');
    } else if (before.health !== task.health) {
      push(
        `task ${shortArn(arn)} ${before.health} → ${task.health}`,
        task.health === 'HEALTHY' ? 'good' : 'warn',
      );
    }
  }
  for (const arn of prevTasks.keys()) {
    if (!nextTasks.has(arn)) push(`task stopped ${shortArn(arn)}`, 'warn');
  }
  return events;
}

function httpEvents(prev: StatusSnapshot, next: StatusSnapshot, at: string): DashboardEvent[] {
  const events: DashboardEvent[] = [];
  const push = (text: string, kind: DashboardEvent['kind']) => events.push({ at, text, kind });
  const prevHttp = new Map(prev.health.results.map((r) => [r.path, r]));
  for (const result of next.health.results) {
    const before = prevHttp.get(result.path);
    if (before && (before.ok !== result.ok || before.status !== result.status)) {
      const show = (s: number) => (s === 0 ? '✗' : String(s));
      push(`${result.path} ${show(before.status)} → ${show(result.status)}`, result.ok ? 'good' : 'warn');
    }
  }
  return events;
}

function infrastructureEvents(prev: StatusSnapshot, next: StatusSnapshot, at: string): DashboardEvent[] {
  const events: DashboardEvent[] = [];
  const push = (text: string, kind: DashboardEvent['kind']) => events.push({ at, text, kind });
  if (prev.rds.status !== next.rds.status) {
    push(`rds → ${next.rds.status}`, next.rds.status === 'available' ? 'good' : 'warn');
  }
  if (prev.service.circuitBreakerEnabled !== next.service.circuitBreakerEnabled) {
    push(
      `circuit breaker ${next.service.circuitBreakerEnabled ? 'enabled' : 'disabled'}`,
      next.service.circuitBreakerEnabled ? 'info' : 'warn',
    );
  }
  return events;
}

function imageIdentity(snapshot: StatusSnapshot): string | null {
  return snapshot.image?.digest ?? snapshot.image?.ref ?? null;
}

export type StagePhase = 'pending' | 'active' | 'done' | 'failed' | 'unknown';

export interface StageTrackerState {
  readonly register: StagePhase;
  readonly roll: StagePhase;
  readonly verify: StagePhase;
  readonly smoke: StagePhase;
  readonly prune: StagePhase;
}

/** prune is 'unknown' by design in Phase 1: not inferable from read-only AWS
 * state. Phase 2's stage-event file upgrades it (docs/TUI-ROADMAP.md). */
export const INITIAL_TRACKER: StageTrackerState = {
  register: 'pending', roll: 'pending', verify: 'pending', smoke: 'pending', prune: 'unknown',
};

/** The dashboard auto-expands its deploy-aware layout while this is true. */
export function isRolloutActive(snap: StatusSnapshot): boolean {
  return snap.service.rollout !== 'COMPLETED';
}

/**
 * Advance the stage tracker from one poll to the next. Inference rules
 * (read-only; see spec — roll vs verify cannot be split more precisely):
 * a rollout in progress implies a registered revision (register=done,
 * roll=active); IN_PROGRESS→COMPLETED marks roll+verify done; FAILED marks
 * roll failed; smoke reflects the dashboard's own probes once the roll is
 * done. A COMPLETED→IN_PROGRESS transition is a NEW rollout: reset first.
 */
export function nextTracker(
  tracker: StageTrackerState,
  prev: StatusSnapshot,
  next: StatusSnapshot,
): StageTrackerState {
  const startedRolling = prev.service.rollout === 'COMPLETED' && next.service.rollout !== 'COMPLETED';
  const t = startedRolling ? INITIAL_TRACKER : tracker;

  let register = t.register;
  let roll = t.roll;
  let verify = t.verify;

  if (next.service.rollout !== 'COMPLETED' || prev.service.taskDef !== next.service.taskDef) {
    register = 'done';
  }
  if (next.service.rollout === 'IN_PROGRESS') roll = 'active';
  if (prev.service.rollout === 'IN_PROGRESS' && next.service.rollout === 'COMPLETED') {
    roll = 'done';
    verify = 'done';
  }
  if (next.service.rollout === 'FAILED') roll = 'failed';

  // Smoke reflects the probes ONLY once the roll is done: while a roll is
  // active (or after FAILED) the probes still hit the OLD tasks, so a green
  // result proves nothing about the new revision — smoke stays pending.
  const smoke: StagePhase = roll === 'done' ? (next.health.ok ? 'done' : 'failed') : t.smoke;

  return { register, roll, verify, smoke, prune: 'unknown' };
}

/**
 * The at-a-glance panel-health beacon that drives the dashboard's border
 * color — kept HERE (pure, tested) rather than in the render file so a
 * regressed disjunct can't silently paint the frame green during an outage:
 *   'alarm'     — something is actually wrong (rds not available, any probe
 *                 down, any task not HEALTHY, or the rollout FAILED)
 *   'deploying' — a rollout is in progress and nothing is (yet) unhealthy
 *   'good'      — settled and healthy
 * The render layer maps these three tones to Ink colors. `health.ok` is the
 * canonical "all probes ok" field (aws/health.ts) — reused, not recomputed.
 */
export type PanelTone = 'good' | 'deploying' | 'alarm';

export function panelTone(snap: StatusSnapshot): PanelTone {
  const unhealthy =
    !rdsAvailable(snap.rds.status) ||
    !snap.health.ok ||
    snap.tasks.some((t) => !taskHealthy(t.health)) ||
    snap.service.rollout === 'FAILED';
  if (unhealthy) return 'alarm';
  return isRolloutActive(snap) ? 'deploying' : 'good';
}

/** ISO instant → the operator's LOCAL wall clock (HH:MM:SS). Slicing the ISO
 * string would read hours off in a non-UTC zone (e.g. +5:30 in ap-south-1). */
export function localClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour12: false });
}

/** Compact relative age ("3d 4h", "2h 5m", "12m", "45s") for a task's ISO
 * start time, given the current time in ms. Clamps a future start to 0. */
export function relativeAge(isoStart: string, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - new Date(isoStart).getTime()) / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

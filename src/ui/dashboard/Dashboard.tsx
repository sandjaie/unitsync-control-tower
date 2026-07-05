/**
 * File: src/ui/dashboard/Dashboard.tsx
 * Purpose: Live status dashboard (TUI Phase 1) — the Ink render layer over
 *   snapshot-diff's pure logic. Polls fetchStatusSnapshot every 7s, flashes
 *   changed fields ~1.5s, keeps a rolling 8-entry event log, and expands a
 *   register→roll→verify→smoke→prune stage tracker while a rollout is
 *   converging. Esc/q resolves runDashboard (back to the menu); Ctrl+C
 *   exits uct. A failed poll keeps the last snapshot and retries — never
 *   crashes. Render-only by design: no test imports this file (UCT-12).
 * Consumers: index.ts (interactive Status).
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import React, { useEffect, useRef, useState } from 'react';
import { render, Box, Text, useInput, useStdout } from 'ink';
import type { AwsClients } from '../../aws/clients.js';
import type { EnvConfig } from '../../config/environments.js';
import { fetchStatusSnapshot, type StatusSnapshot } from '../../commands/status.js';
import {
  shortArn,
  countsConverged,
  breakerLabel,
  rdsAvailable,
  taskHealthy,
  httpStatusText,
} from '../format.js';
import {
  diffSnapshots,
  deriveEvents,
  nextTracker,
  isRolloutActive,
  INITIAL_TRACKER,
  type ChangedFields,
  type DashboardEvent,
  type StagePhase,
  type StageTrackerState,
} from './snapshot-diff.js';

const POLL_MS = 7000;
const FLASH_MS = 1500;
const MAX_EVENTS = 8;
// Preferred panel width so a wide terminal doesn't stretch the frame edge to
// edge — clamped to the actual terminal width so a narrow one never overflows
// the border past the content (a plain fixed width would).
const PANEL_WIDTH = 96;

// The control tower's identity: emerald accent (matches theme.ts's ▚▚▚
// banner), amber while deploying, red when something is actually wrong.
const ACCENT = 'green';
const DEPLOYING = 'yellow';
const ALARM = 'red';

type ExitReason = 'menu' | 'quit';

/** Overall panel health drives the border color — an at-a-glance beacon:
 * red if anything is unhealthy, amber during a rollout, else emerald. */
function panelTone(snap: StatusSnapshot): string {
  const unhealthy =
    !rdsAvailable(snap.rds.status) ||
    !snap.health.results.every((r) => r.ok) ||
    snap.tasks.some((t) => !taskHealthy(t.health)) ||
    snap.service.rollout === 'FAILED';
  if (unhealthy) return ALARM;
  return isRolloutActive(snap) ? DEPLOYING : ACCENT;
}

/** Flash background per kind; a changed field briefly inverts to catch the eye. */
function Flash({ id, flashes, children }: { id: string; flashes: ChangedFields; children: React.ReactNode }) {
  const kind = flashes.get(id);
  if (!kind) return <Text>{children}</Text>;
  const bg = kind === 'good' ? 'green' : kind === 'bad' ? 'red' : 'blue';
  return (
    <Text backgroundColor={bg} color="black">
      {' '}
      {children}{' '}
    </Text>
  );
}

/** A dim uppercase section heading — the spatial grouping (SERVICE / TASKS
 * / HEALTH / EVENTS) that gives the panel hierarchy. */
function Section({ title, tone = 'gray' }: { title: string; tone?: string }) {
  return (
    <Text color={tone} bold>
      {title}
    </Text>
  );
}

const STAGE_GLYPH: Record<StagePhase, { glyph: string; color: string }> = {
  done: { glyph: '✓', color: 'green' },
  active: { glyph: '◐', color: 'yellow' },
  failed: { glyph: '✗', color: 'red' },
  pending: { glyph: '○', color: 'gray' },
  unknown: { glyph: '·', color: 'gray' },
};

function Stage({ name, phase }: { name: string; phase: StagePhase }) {
  const { glyph, color } = STAGE_GLYPH[phase];
  return (
    <Text>
      {'  '}
      <Text color={color}>
        {glyph} {name}
      </Text>
    </Text>
  );
}

/** fetchedAt is UTC ISO; render the operator's LOCAL wall clock — slicing
 * the ISO string would read 5.5h off in ap-south-1 (review finding). */
function localClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour12: false });
}

function EventLine({ event }: { event: DashboardEvent }) {
  const color = event.kind === 'good' ? 'green' : event.kind === 'warn' ? 'yellow' : 'gray';
  return (
    <Text>
      <Text dimColor>{localClock(event.at)}</Text> <Text color={color}>{event.text}</Text>
    </Text>
  );
}

interface DashboardProps {
  readonly clients: AwsClients;
  readonly env: EnvConfig;
  readonly onExit: (reason: ExitReason) => void;
}

function Dashboard({ clients, env, onExit }: DashboardProps) {
  const { stdout } = useStdout();
  const panelWidth = Math.min(PANEL_WIDTH, stdout?.columns ?? PANEL_WIDTH);
  const [snap, setSnap] = useState<StatusSnapshot | null>(null);
  const [flashes, setFlashes] = useState<ChangedFields>(new Map());
  const [events, setEvents] = useState<DashboardEvent[]>([]);
  const [tracker, setTracker] = useState<StageTrackerState>(INITIAL_TRACKER);
  const [pollError, setPollError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const prevRef = useRef<StatusSnapshot | null>(null);
  const inFlight = useRef(false);
  const lastFetch = useRef(0);
  const flashTimer = useRef<NodeJS.Timeout | null>(null);

  useInput((input, key) => {
    if (key.escape || input === 'q') onExit('menu');
    else if (key.ctrl && input === 'c') onExit('quit');
  });

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      if (inFlight.current) return; // a slow poll must not stack requests
      inFlight.current = true;
      try {
        const next = await fetchStatusSnapshot(clients, env);
        if (cancelled) return;
        const prev = prevRef.current;
        if (prev) {
          const changed = diffSnapshots(prev, next);
          if (changed.size > 0) {
            setFlashes(changed);
            // One live clear-timer at a time: a stale timer from a previous
            // poll must not wipe THIS poll's flashes early (review finding).
            if (flashTimer.current) clearTimeout(flashTimer.current);
            flashTimer.current = setTimeout(() => {
              if (!cancelled) setFlashes(new Map());
            }, FLASH_MS);
          }
          setEvents((existing) => [...deriveEvents(prev, next), ...existing].slice(0, MAX_EVENTS));
          setTracker((t) => nextTracker(t, prev, next));
        }
        prevRef.current = next;
        lastFetch.current = Date.now();
        setSnap(next);
        setPollError(null);
      } catch (e) {
        if (!cancelled) setPollError((e as Error).message);
      } finally {
        inFlight.current = false;
      }
    };
    void tick();
    const poll = setInterval(() => void tick(), POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(clock);
      if (flashTimer.current) clearTimeout(flashTimer.current);
    };
  }, [clients, env]);

  if (!snap) {
    return (
      <Box padding={1}>
        <Text dimColor>{pollError ? `⚠ ${pollError} — retrying…` : 'Fetching status…'}</Text>
      </Box>
    );
  }

  const svc = snap.service;
  const agoS = Math.max(0, Math.round((now - lastFetch.current) / 1000));
  const nextS = Math.max(0, Math.ceil((lastFetch.current + POLL_MS - now) / 1000));
  const deploying = isRolloutActive(snap);
  const tone = panelTone(snap);
  // Predicates/words shared with showStatus via ui/format.ts (no drift).
  const countGlyph = countsConverged(svc) ? '✓' : '◐';
  const stateGlyph = (ok: boolean) => (ok ? '✓' : '◐');

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tone}
      width={panelWidth}
      paddingX={2}
      paddingY={1}
    >
      {/* Title bar: env + deploy pill, and the live clock right-aligned. The
          ▚▚▚ mark is already shown by the launch banner — not repeated here. */}
      <Box justifyContent="space-between" marginBottom={1}>
        <Text>
          <Text bold color="white">
            {env.label} backend
          </Text>
          {deploying && <Text color={DEPLOYING}> ● deploying</Text>}
        </Text>
        <Text dimColor>
          updated {agoS}s ago · next in {nextS}s
        </Text>
      </Box>
      {pollError && (
        <Box marginBottom={1}>
          <Text color={DEPLOYING}>⚠ poll failed — showing last data, retrying: {pollError}</Text>
        </Box>
      )}

      {/* ROLLOUT — the stage tracker, framed, only while a rollout is live. */}
      {(deploying || tracker.roll !== 'pending') && (
        <Box flexDirection="column" marginBottom={1}>
          <Section title="ROLLOUT" tone={DEPLOYING} />
          <Box>
            <Stage name="register" phase={tracker.register} />
            <Stage name="roll" phase={tracker.roll} />
            <Stage name="verify" phase={tracker.verify} />
            <Stage name="smoke" phase={tracker.smoke} />
            <Stage name="prune" phase={tracker.prune} />
          </Box>
        </Box>
      )}

      {/* SERVICE */}
      <Box flexDirection="column" marginBottom={1}>
        <Section title="SERVICE" />
        <Text>
          {'  '}
          <Flash id="service.status" flashes={flashes}>
            <Text color={svc.status === 'ACTIVE' ? ACCENT : ALARM} bold>
              {svc.status}
            </Text>
          </Flash>
          {'   '}
          <Text color={countsConverged(svc) ? ACCENT : DEPLOYING}>{countGlyph}</Text>{' '}
          <Flash id="service.counts" flashes={flashes}>
            <Text bold>
              {svc.running}/{svc.desired}
            </Text>{' '}
            <Text dimColor>running</Text>
          </Flash>
          {'   '}
          <Text dimColor>rollout</Text>{' '}
          <Flash id="service.rollout" flashes={flashes}>
            <Text bold>{svc.rollout}</Text>
          </Flash>
          {'   '}
          <Text dimColor>breaker</Text>{' '}
          <Flash id="breaker" flashes={flashes}>
            <Text color={svc.circuitBreakerEnabled ? ACCENT : DEPLOYING}>
              {breakerLabel(svc.circuitBreakerEnabled)}
            </Text>
          </Flash>
        </Text>
        <Text>
          {'  '}
          <Text dimColor>taskDef </Text>
          <Flash id="service.taskDef" flashes={flashes}>
            {shortArn(svc.taskDef)}
          </Flash>
        </Text>
        {snap.image && (
          <Text>
            {'  '}
            <Text dimColor>image   </Text>
            <Flash id="image" flashes={flashes}>
              {snap.image.tag} <Text dimColor>(sha {snap.image.sha})</Text>
            </Flash>
          </Text>
        )}
      </Box>

      {/* TASKS */}
      <Box flexDirection="column" marginBottom={1}>
        <Section title="TASKS" />
        {snap.tasks.length === 0 && (
          <Text>
            {'  '}
            <Text dimColor>no running tasks</Text>
          </Text>
        )}
        {snap.tasks.map((task) => (
          <Text key={task.taskArn}>
            {'  '}
            <Text color={taskHealthy(task.health) ? ACCENT : DEPLOYING}>
              {taskHealthy(task.health) ? '●' : '◐'}
            </Text>{' '}
            <Flash id={`task:${task.taskArn}`} flashes={flashes}>
              <Text>{task.lastStatus}</Text> <Text dimColor>/</Text>{' '}
              <Text color={taskHealthy(task.health) ? ACCENT : DEPLOYING}>{task.health}</Text>
            </Flash>
            {task.startedAt && <Text dimColor>   up {relativeAge(task.startedAt, now)}</Text>}
          </Text>
        ))}
      </Box>

      {/* HEALTH */}
      <Box flexDirection="column">
        <Section title="HEALTH" />
        <Text>
          {'  '}
          <Text dimColor>rds </Text>
          <Flash id="rds" flashes={flashes}>
            <Text color={rdsAvailable(snap.rds.status) ? ACCENT : ALARM}>
              {stateGlyph(rdsAvailable(snap.rds.status))} {snap.rds.status}
            </Text>
          </Flash>
          {snap.health.results.map((result) => (
            <React.Fragment key={result.path}>
              {'    '}
              <Text dimColor>/{result.path} </Text>
              <Flash id={`http:${result.path}`} flashes={flashes}>
                <Text color={result.ok ? ACCENT : ALARM}>{httpStatusText(result)}</Text>
              </Flash>
            </React.Fragment>
          ))}
        </Text>
      </Box>

      {/* EVENTS — the live narrative, only once there is something to narrate. */}
      {events.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Section title="EVENTS" />
          {events.map((event, i) => (
            <Box key={`${event.at}-${i}`}>
              <Text> </Text>
              <EventLine event={event} />
            </Box>
          ))}
        </Box>
      )}

      <Box marginTop={1}>
        <Text dimColor>Esc/q menu · Ctrl+C exit</Text>
      </Box>
    </Box>
  );
}

/** Compact relative age ("3d 4h", "12m", "45s") for a task's ISO start time. */
function relativeAge(isoStart: string, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - new Date(isoStart).getTime()) / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/** Mount the dashboard; resolve when the operator returns to the menu.
 * Ctrl+C exits the whole process (matching clack's cancel behavior). */
export async function runDashboard(clients: AwsClients, env: EnvConfig): Promise<void> {
  // Cast keeps the union: tsc can't see the closure assignment below and
  // would otherwise narrow `reason` to 'menu', making the 'quit' check TS2367.
  let reason = 'menu' as ExitReason;
  const app = render(
    <Dashboard
      clients={clients}
      env={env}
      onExit={(r) => {
        reason = r;
        app.unmount();
      }}
    />,
    { exitOnCtrlC: false },
  );
  await app.waitUntilExit();
  if (reason === 'quit') process.exit(0);
}

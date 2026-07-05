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
import { render, Box, Text, useInput } from 'ink';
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

type ExitReason = 'menu' | 'quit';

/** Flash background per kind; changed fields briefly invert for the eye. */
function Flash({ id, flashes, children }: { id: string; flashes: ChangedFields; children: React.ReactNode }) {
  const kind = flashes.get(id);
  if (!kind) return <Text>{children}</Text>;
  const bg = kind === 'good' ? 'green' : kind === 'bad' ? 'red' : 'blue';
  return (
    <Text backgroundColor={bg} color="black">
      {children}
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
  // Predicates/words shared with showStatus via ui/format.ts (no drift).
  const countGlyph = countsConverged(svc) ? '✓' : '◐';

  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      <Box justifyContent="space-between">
        <Text>
          <Text bold color="cyan">
            {env.label} backend
          </Text>
          {deploying && <Text color="yellow"> ● deploying</Text>}
        </Text>
        <Text dimColor>
          updated {agoS}s ago · next in {nextS}s
        </Text>
      </Box>
      {pollError && <Text color="yellow">⚠ poll failed — showing last data, retrying: {pollError}</Text>}
      <Box height={1} />

      {(deploying || tracker.roll !== 'pending') && (
        <Box flexDirection="column" marginBottom={1}>
          <Text dimColor>rollout stages</Text>
          <Box>
            <Stage name="register" phase={tracker.register} />
            <Stage name="roll" phase={tracker.roll} />
            <Stage name="verify" phase={tracker.verify} />
            <Stage name="smoke" phase={tracker.smoke} />
            <Stage name="prune" phase={tracker.prune} />
          </Box>
        </Box>
      )}

      <Box flexDirection="column">
        <Text>
          <Text color="blueBright">service</Text>{'   '}
          <Flash id="service.status" flashes={flashes}>{svc.status}</Flash>{'   '}
          <Flash id="service.counts" flashes={flashes}>
            {countGlyph} {svc.running}/{svc.desired} running
          </Flash>{'   '}
          <Text color="blueBright">rollout</Text>{' '}
          <Flash id="service.rollout" flashes={flashes}>{svc.rollout}</Flash>
        </Text>
        <Text>
          <Text color="blueBright">taskDef</Text>{'   '}
          <Flash id="service.taskDef" flashes={flashes}>{shortArn(svc.taskDef)}</Flash>
        </Text>
        {snap.image && (
          <Text>
            <Text color="blueBright">image</Text>{'     '}
            <Flash id="image" flashes={flashes}>
              {snap.image.tag} (sha {snap.image.sha})
            </Flash>
          </Text>
        )}
        <Text>
          <Text color="blueBright">breaker</Text>{'   '}
          <Flash id="breaker" flashes={flashes}>
            {breakerLabel(svc.circuitBreakerEnabled)}
          </Flash>
        </Text>
        <Text>
          <Text color="blueBright">rds</Text>{'       '}
          <Flash id="rds" flashes={flashes}>
            {rdsAvailable(snap.rds.status) ? '✓' : '◐'} {snap.rds.status}
          </Flash>
        </Text>
        {snap.tasks.map((task) => (
          <Text key={task.taskArn}>
            <Text color="blueBright">task</Text>{'      '}
            <Flash id={`task:${task.taskArn}`} flashes={flashes}>
              {taskHealthy(task.health) ? '✓' : '◐'} {task.lastStatus}/{task.health} {task.startedAt ?? ''}
            </Flash>
          </Text>
        ))}
        {snap.health.results.map((result) => (
          <Text key={result.path}>
            <Text color="blueBright">http</Text>{'      '}
            <Flash id={`http:${result.path}`} flashes={flashes}>
              /{result.path} {httpStatusText(result)}
            </Flash>
          </Text>
        ))}
      </Box>

      {events.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>{'┄'.repeat(56)}</Text>
          {events.map((event, i) => (
            <EventLine key={`${event.at}-${i}`} event={event} />
          ))}
        </Box>
      )}

      <Box marginTop={1}>
        <Text dimColor>Esc/q back to menu · Ctrl+C exit</Text>
      </Box>
    </Box>
  );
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

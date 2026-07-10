/**
 * File: cli/src/ui/dashboard/Dashboard.tsx
 * Purpose: Live status dashboard (TUI Phase 1) — the Ink render layer over
 *   snapshot-diff's pure logic. Polls fetchStatusSnapshot every 7s, flashes
 *   changed fields ~1.5s, keeps a rolling 8-entry event log, and expands a
 *   register→roll→verify→smoke→prune stage tracker while a rollout is
 *   converging. Esc resolves runDashboard (back to the menu); Ctrl+C is the
 *   OS interrupt. A failed poll keeps the last snapshot and retries — never
 *   crashes. Render-only by design: no test imports this file (UCT-12).
 * Consumers: cli/src/index.ts, cli/src/ui/shell/Shell.tsx
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import React, { useEffect, useRef, useState } from 'react';
import { render, Box, Text, useInput, useStdout } from 'ink';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../../backend/src/config/environments.js';
import { fetchStatusSnapshot, frontendRowCells, type StatusSnapshot } from '../../commands/status.js';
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
  panelTone,
  localClock,
  relativeAge,
  INITIAL_TRACKER,
  type ChangedFields,
  type DashboardEvent,
  type PanelTone,
  type StagePhase,
  type StageTrackerState,
} from './snapshot-diff.js';
import { HelpBar, HINT } from '../help-bar.js';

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

/** Map the pure PanelTone (snapshot-diff) to this theme's Ink colors. */
const TONE_COLOR: Record<PanelTone, string> = {
  good: ACCENT,
  deploying: DEPLOYING,
  alarm: ALARM,
};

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
  readonly onExit: () => void;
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

  useInput((_input, key) => {
    if (key.escape) onExit();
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
  const tone = TONE_COLOR[panelTone(snap)];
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
              {snap.image.tag ?? snap.image.ref}{' '}
              {snap.image.sha && <Text dimColor>(sha {snap.image.sha})</Text>}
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

      {/* FRONTENDS — per provisioned Vite app: deploy stamp, index.html age, CF
          state. Informational: does NOT drive panelTone/border color. */}
      {snap.frontends.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Section title="FRONTENDS" />
          {snap.frontends.map((f) => (
            <Text key={f.key}>
              {'  '}
              <Text bold>{f.key.padEnd(9)}</Text>{' '}
              {f.error ? (
                <Text color={ALARM}>⚠ {f.error}</Text>
              ) : (
                <>
                  <Flash id={`frontend:${f.key}`} flashes={flashes}>
                    <Text>{f.version ?? 'not yet stamped'}</Text>
                  </Flash>
                  {f.lastModified && <Text dimColor>   {relativeAge(f.lastModified, now)} ago</Text>}
                  {/* CF cell via the shared helper so terminal + dashboard agree,
                      incl. the 'invalidating' signal (cache still propagating). */}
                  <Text dimColor>   {frontendRowCells(f, now).cf}</Text>
                </>
              )}
            </Text>
          ))}
        </Box>
      )}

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

      <HelpBar hints={[HINT.back]} />
    </Box>
  );
}

/** Mount the dashboard; resolve when the operator returns to the menu.
 * Ctrl+C is the OS interrupt (default Ink behavior). */
export async function runDashboard(clients: AwsClients, env: EnvConfig): Promise<void> {
  const app = render(
    <Dashboard
      clients={clients}
      env={env}
      onExit={() => {
        app.unmount();
      }}
    />,
  );
  await app.waitUntilExit();
}

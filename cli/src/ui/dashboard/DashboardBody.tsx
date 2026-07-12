/**
 * File: cli/src/ui/dashboard/DashboardBody.tsx
 * Purpose: Render-only Ink panels for the live dashboard. Receives prepared
 *   poll state and lays out service, task, health, frontend, rollout, and
 *   event sections.
 * Consumers: cli/src/ui/dashboard/Dashboard.tsx
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import React from 'react';
import { Box, Text } from 'ink';
import type { EnvConfig } from '../../../../backend/src/config/environments.js';
import { frontendRowCells, type StatusSnapshot } from '../../commands/status.js';
import {
  breakerLabel,
  countsConverged,
  httpStatusText,
  rdsAvailable,
  shortArn,
  taskHealthy,
} from '../format.js';
import { HelpBar, HINT } from '../help-bar.js';
import {
  isRolloutActive,
  localClock,
  panelTone,
  relativeAge,
  type ChangedFields,
  type DashboardEvent,
  type PanelTone,
  type StagePhase,
  type StageTrackerState,
} from './snapshot-diff.js';
import { DASHBOARD_POLL_MS } from './use-dashboard-poll.js';

// The control tower's identity: emerald accent (matches theme.ts's ▚▚▚ banner),
// amber while deploying, red when something is actually wrong.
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

/** A dim uppercase section heading — the spatial grouping that gives the panel hierarchy. */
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

export interface DashboardBodyProps {
  readonly env: EnvConfig;
  readonly snap: StatusSnapshot;
  readonly flashes: ChangedFields;
  readonly events: DashboardEvent[];
  readonly tracker: StageTrackerState;
  readonly pollError: string | null;
  readonly now: number;
  readonly lastFetchMs: number;
  readonly panelWidth: number;
}

export function DashboardBody({
  env,
  snap,
  flashes,
  events,
  tracker,
  pollError,
  now,
  lastFetchMs,
  panelWidth,
}: DashboardBodyProps) {
  const svc = snap.service;
  const agoS = Math.max(0, Math.round((now - lastFetchMs) / 1000));
  const nextS = Math.max(0, Math.ceil((lastFetchMs + DASHBOARD_POLL_MS - now) / 1000));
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

      <ServicePanel svc={svc} snap={snap} flashes={flashes} countGlyph={countGlyph} />
      <TasksPanel snap={snap} flashes={flashes} now={now} />
      <HealthPanel snap={snap} flashes={flashes} stateGlyph={stateGlyph} />
      <FrontendsPanel snap={snap} flashes={flashes} now={now} />
      <EventsPanel events={events} />
      <HelpBar hints={[HINT.back]} />
    </Box>
  );
}

function ServicePanel({
  svc,
  snap,
  flashes,
  countGlyph,
}: {
  svc: StatusSnapshot['service'];
  snap: StatusSnapshot;
  flashes: ChangedFields;
  countGlyph: string;
}) {
  return (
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
            {snap.image.tag ?? snap.image.ref} {snap.image.sha && <Text dimColor>(sha {snap.image.sha})</Text>}
          </Flash>
        </Text>
      )}
    </Box>
  );
}

function TasksPanel({ snap, flashes, now }: { snap: StatusSnapshot; flashes: ChangedFields; now: number }) {
  return (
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
  );
}

function HealthPanel({
  snap,
  flashes,
  stateGlyph,
}: {
  snap: StatusSnapshot;
  flashes: ChangedFields;
  stateGlyph: (ok: boolean) => string;
}) {
  return (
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
  );
}

function FrontendsPanel({ snap, flashes, now }: { snap: StatusSnapshot; flashes: ChangedFields; now: number }) {
  if (snap.frontends.length === 0) return null;
  return (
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
  );
}

function EventsPanel({ events }: { events: DashboardEvent[] }) {
  if (events.length === 0) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Section title="EVENTS" />
      {events.map((event, i) => (
        <Box key={`${event.at}-${i}`}>
          <Text> </Text>
          <EventLine event={event} />
        </Box>
      ))}
    </Box>
  );
}

/**
 * File: cli/src/ui/dashboard/use-dashboard-poll.ts
 * Purpose: Polling state/effects for the live Ink dashboard. Keeps snapshot
 *   fetches, change flashes, rollout tracking, and retry errors out of render.
 * Consumers: cli/src/ui/dashboard/Dashboard.tsx, cli/src/ui/dashboard/DashboardBody.tsx
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import { useEffect, useRef, useState } from 'react';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../../backend/src/config/environments.js';
import { fetchStatusSnapshot, type StatusSnapshot } from '../../commands/status.js';
import {
  diffSnapshots,
  deriveEvents,
  nextTracker,
  INITIAL_TRACKER,
  type ChangedFields,
  type DashboardEvent,
  type StageTrackerState,
} from './snapshot-diff.js';

export const DASHBOARD_POLL_MS = 7000;
const FLASH_MS = 1500;
const MAX_EVENTS = 8;

export interface DashboardPollState {
  readonly snap: StatusSnapshot | null;
  readonly flashes: ChangedFields;
  readonly events: DashboardEvent[];
  readonly tracker: StageTrackerState;
  readonly pollError: string | null;
  readonly now: number;
  readonly lastFetchMs: number;
}

export function useDashboardPoll(clients: AwsClients, env: EnvConfig): DashboardPollState {
  const [snap, setSnap] = useState<StatusSnapshot | null>(null);
  const [flashes, setFlashes] = useState<ChangedFields>(new Map());
  const [events, setEvents] = useState<DashboardEvent[]>([]);
  const [tracker, setTracker] = useState<StageTrackerState>(INITIAL_TRACKER);
  const [pollError, setPollError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [lastFetchMs, setLastFetchMs] = useState(0);
  const prevRef = useRef<StatusSnapshot | null>(null);
  const inFlight = useRef(false);
  const flashTimer = useRef<NodeJS.Timeout | null>(null);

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
        setLastFetchMs(Date.now());
        setSnap(next);
        setPollError(null);
      } catch (e) {
        if (!cancelled) setPollError((e as Error).message);
      } finally {
        inFlight.current = false;
      }
    };
    void tick();
    const poll = setInterval(() => void tick(), DASHBOARD_POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(clock);
      if (flashTimer.current) clearTimeout(flashTimer.current);
    };
  }, [clients, env]);

  return { snap, flashes, events, tracker, pollError, now, lastFetchMs };
}

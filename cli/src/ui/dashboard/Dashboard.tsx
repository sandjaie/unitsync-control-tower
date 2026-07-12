/**
 * File: cli/src/ui/dashboard/Dashboard.tsx
 * Purpose: Live status dashboard (TUI Phase 1) mount/layout wrapper. Polling
 *   lives in use-dashboard-poll; render sections live in DashboardBody. Esc
 *   resolves runDashboard (back to the menu); Ctrl+C is the OS interrupt.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/ui/shell/dispatch-resolved-action.ts
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import { render, Box, Text, useInput, useStdout } from 'ink';
import type { AwsClients } from '../../../../backend/src/aws/clients.js';
import type { EnvConfig } from '../../../../backend/src/config/environments.js';
import { DashboardBody } from './DashboardBody.js';
import { useDashboardPoll } from './use-dashboard-poll.js';

// Preferred panel width so a wide terminal doesn't stretch the frame edge to
// edge — clamped to the actual terminal width so a narrow one never overflows
// the border past the content (a plain fixed width would).
const PANEL_WIDTH = 96;

interface DashboardProps {
  readonly clients: AwsClients;
  readonly env: EnvConfig;
  readonly onExit: () => void;
}

function Dashboard({ clients, env, onExit }: DashboardProps) {
  const { stdout } = useStdout();
  const panelWidth = Math.min(PANEL_WIDTH, stdout?.columns ?? PANEL_WIDTH);
  const poll = useDashboardPoll(clients, env);

  useInput((_input, key) => {
    if (key.escape) onExit();
  });

  if (!poll.snap) {
    return (
      <Box padding={1}>
        <Text dimColor>{poll.pollError ? `⚠ ${poll.pollError} — retrying…` : 'Fetching status…'}</Text>
      </Box>
    );
  }

  return (
    <DashboardBody
      env={env}
      snap={poll.snap}
      flashes={poll.flashes}
      events={poll.events}
      tracker={poll.tracker}
      pollError={poll.pollError}
      now={poll.now}
      lastFetchMs={poll.lastFetchMs}
      panelWidth={panelWidth}
    />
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

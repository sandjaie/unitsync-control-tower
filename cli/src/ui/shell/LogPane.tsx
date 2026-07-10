/**
 * File: cli/src/ui/shell/LogPane.tsx
 * Purpose: Presentational fixed-height pane for captured build output. Shows a
 *   bordered window into a log-buffer LogViewport; scroll state is owned by
 *   the caller (DeployView), this just renders `visibleLines(viewport)` and an
 *   honest live/scroll-position footer. Replaces raw stdio:'inherit' spill.
 * Consumers: cli/src/ui/deploy-view/DeployView.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text } from 'ink';
import { visibleLines, atBottom, type LogViewport } from './log-buffer.js';

export function LogPane({
  viewport,
  live = true,
}: {
  readonly viewport: LogViewport;
  readonly live?: boolean;
}): React.ReactElement {
  const tail = visibleLines(viewport);
  const following = atBottom(viewport);
  const status = live
    ? '● live · ↑↓ PgUp/PgDn'
    : following
      ? 'ended'
      : 'ended · ↑↓ PgUp/PgDn';
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1}>
      <Box justifyContent="space-between">
        <Text dimColor>output</Text>
        <Text color={live ? 'green' : 'gray'}>{status}</Text>
      </Box>
      {tail.length === 0 ? (
        <Text dimColor>(no output yet)</Text>
      ) : (
        tail.map((l, i) => (
          <Text key={i} dimColor>
            {l}
          </Text>
        ))
      )}
    </Box>
  );
}

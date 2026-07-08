/**
 * File: src/ui/shell/LogPane.tsx
 * Purpose: Presentational fixed-height pane for captured build output. Shows a
 *   bordered window of the tail lines; scroll state is owned by the caller
 *   (log-buffer viewport). Replaces raw stdio:'inherit' spill.
 * Consumers: ui/deploy-view/DeployView.tsx.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text } from 'ink';

export function LogPane({
  lines,
  height,
  live = true,
}: {
  readonly lines: readonly string[];
  readonly height: number;
  readonly live?: boolean;
}): React.ReactElement {
  const tail = lines.slice(-height);
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1}>
      <Box justifyContent="space-between">
        <Text dimColor>output</Text>
        <Text color={live ? 'green' : 'gray'}>{live ? '● live · ↑↓ PgUp/PgDn' : 'ended'}</Text>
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

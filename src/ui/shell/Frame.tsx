/**
 * File: src/ui/shell/Frame.tsx
 * Purpose: The persistent chrome every shell screen renders inside — header
 *   (env · region · breadcrumb) and footer (HelpBar). This is what makes "one
 *   nav scheme, everywhere" visible: identical header/footer on every screen.
 * Consumers: none yet — the shell root (added later).
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text } from 'ink';
import { HelpBar, type KeyHint } from '../help-bar.js';

export function Frame({
  envLabel,
  region,
  crumbs,
  hints,
  children,
}: {
  readonly envLabel: string;
  readonly region: string;
  readonly crumbs: readonly string[];
  readonly hints: readonly KeyHint[];
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" paddingX={1}>
        <Text>
          env <Text color="green">{envLabel}</Text> · AWS <Text color="cyan">{region}</Text>
        </Text>
        <Text dimColor>{crumbs.join(' › ')}</Text>
      </Box>
      <Box flexDirection="column" paddingX={1} paddingY={1}>
        {children}
      </Box>
      <HelpBar hints={hints} />
    </Box>
  );
}

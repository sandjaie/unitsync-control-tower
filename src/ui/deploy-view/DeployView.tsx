/**
 * File: src/ui/deploy-view/DeployView.tsx
 * Purpose: The Ink render layer for the live deploy view (TUI Phase 2) over
 *   deploy-state's pure reducer — the stage row, the active roll/build
 *   sub-pane, the failure block, the framed Migration-Safety notice, a
 *   state-reactive border, and the shared HelpBar. Esc returns to the menu
 *   (detaches a live deploy; it runs on). Render-only by design: no test
 *   imports this file (UCT-12).
 * Consumers: ui/deploy-view/run.ts.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import React from 'react';
import { Box, Text, useInput, Static } from 'ink';
import { HelpBar, HINT } from '../help-bar.js';
import { LogPane } from '../shell/LogPane.js';
import { deployTone, type DeployViewState, type StagePhase } from './deploy-state.js';

const TONE_COLOR = { good: 'green', deploying: 'yellow', alarm: 'red' } as const;
const STAGE_GLYPH: Record<StagePhase, { glyph: string; color: string }> = {
  done: { glyph: '✓', color: 'green' },
  active: { glyph: '◐', color: 'yellow' },
  failed: { glyph: '✗', color: 'red' },
  pending: { glyph: '○', color: 'gray' },
};

export function DeployView({
  state,
  envLabel,
  onBack,
}: {
  state: DeployViewState;
  envLabel: string;
  onBack: () => void;
}): React.ReactElement {
  useInput((_input, key) => {
    if (key.escape) onBack();
  });
  const tone = TONE_COLOR[deployTone(state)];
  const activeStage = state.stages.find((s) => s.stage === state.activeStage);

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={tone} paddingX={2} paddingY={1}>
      <Text>
        <Text bold color="white">Deploy → {envLabel} backend</Text>
        {state.ok === true && <Text color="green"> ✓ deployed</Text>}
        {state.ok === false && <Text color="red"> ✗ failed</Text>}
        {state.ok === null && <Text color="yellow"> ● deploying</Text>}
      </Text>

      <Box marginTop={1}>
        {state.stages.map((s) => {
          const g = STAGE_GLYPH[s.phase];
          return (
            <Text key={s.stage}>
              {'  '}
              <Text color={g.color}>{g.glyph} {s.stage}</Text>
            </Text>
          );
        })}
      </Box>

      {state.activeDetail.length > 0 && activeStage && (
        <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor="gray" paddingX={1}>
          <Text dimColor>{activeStage.stage} · live</Text>
          {state.activeDetail.map((line, i) => (
            <Text key={i} dimColor>{line}</Text>
          ))}
        </Box>
      )}

      {state.logLines.length > 0 && <LogPane lines={state.logLines} height={8} live={state.ok === null} />}

      {state.failure && (
        <Box flexDirection="column" marginTop={1}>
          <Text color="red">✗ {state.failure.message}</Text>
        </Box>
      )}

      {/* ALL notes render via <Static> so they persist in scrollback after
          unmount — the migration-safety notice as its own framed block, and
          warn/info (e.g. a non-fatal prune failure) as a colored line so an
          interactive operator never loses a warning the CLI/audit recorded. */}
      <Static items={[...state.notes]}>
        {(note, i) =>
          note.kind === 'migration-safety' ? (
            <Box key={i} flexDirection="column" marginTop={1} borderStyle="round" borderColor="yellow" paddingX={1}>
              <Text color="yellow">⚠ Migration Safety</Text>
              {note.lines.map((line, j) => (
                <Text key={j} dimColor>{line}</Text>
              ))}
            </Box>
          ) : (
            <Box key={i} flexDirection="column" marginTop={1}>
              {note.lines.map((line, j) =>
                note.kind === 'warn' ? (
                  <Text key={j} color="yellow">⚠ {line}</Text>
                ) : (
                  <Text key={j}>{line}</Text>
                ),
              )}
            </Box>
          )
        }
      </Static>

      <HelpBar hints={[HINT.back]} />
    </Box>
  );
}

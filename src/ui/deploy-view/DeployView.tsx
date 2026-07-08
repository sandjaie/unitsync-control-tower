/**
 * File: src/ui/deploy-view/DeployView.tsx
 * Purpose: The Ink render layer for the live deploy view (TUI Phase 2) over
 *   deploy-state's pure reducer — the stage row, the active roll/build
 *   sub-pane, the failure block, the framed Migration-Safety notice, a
 *   state-reactive border, and the shared HelpBar. Esc returns to the menu
 *   (detaches a live deploy; it runs on). Renders state.logLines — the single,
 *   already-capped source of truth from deploy-state.ts — directly through a
 *   local log-buffer ScrollState (useReducer) and wires ↑↓/PgUp/PgDn to it.
 *   No mirrored second buffer: a length-keyed diff-feed against a front-capped
 *   array can freeze forever past the cap (see UCT-14), so DeployView never
 *   owns line history, only a scroll offset over the caller-owned lines.
 *   Render-only by design: no test imports this file (UCT-12).
 * Consumers: ui/deploy-view/run.ts.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import React, { useReducer } from 'react';
import { Box, Text, useInput, Static } from 'ink';
import { HelpBar, HINT } from '../help-bar.js';
import { LogPane } from '../shell/LogPane.js';
import { makeScroll, reduceScroll, visibleWindow } from '../shell/log-buffer.js';
import { deployTone, type DeployViewState, type StagePhase } from './deploy-state.js';

const LOG_HEIGHT = 8;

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
  // Scroll offset only — line history lives solely in state.logLines (the
  // already-capped tail from deploy-state.ts). The viewport is rebuilt from
  // it fresh every render via visibleWindow, so there's no second buffer to
  // desync or freeze past LOG_LINES_MAX.
  const [scroll, dispatchScroll] = useReducer(
    (s: ReturnType<typeof makeScroll>, e: Parameters<typeof reduceScroll>[1]) =>
      reduceScroll(s, e, state.logLines.length, LOG_HEIGHT),
    makeScroll(),
  );

  useInput((_input, key) => {
    if (key.escape) onBack();
    else if (key.upArrow) dispatchScroll({ kind: 'scrollUp' });
    else if (key.downArrow) dispatchScroll({ kind: 'scrollDown' });
    else if (key.pageUp) dispatchScroll({ kind: 'pageUp' });
    else if (key.pageDown) dispatchScroll({ kind: 'pageDown' });
  });
  const viewport = visibleWindow(state.logLines, scroll, LOG_HEIGHT);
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

      {state.logLines.length > 0 && <LogPane viewport={viewport} live={state.ok === null} />}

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

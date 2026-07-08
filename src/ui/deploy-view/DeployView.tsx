/**
 * File: src/ui/deploy-view/DeployView.tsx
 * Purpose: The Ink render layer for the live deploy view (TUI Phase 2) over
 *   deploy-state's pure reducer — the stage row, the active roll/build
 *   sub-pane, the failure block, the framed Migration-Safety notice, a
 *   state-reactive border, and the shared HelpBar. Esc returns to the menu
 *   (detaches a live deploy; it runs on). Also feeds state.logLines into a
 *   log-buffer LogViewport (useReducer) and wires ↑↓/PgUp/PgDn to it, so
 *   LogPane's scroll is real. Render-only by design: no test imports this
 *   file (UCT-12).
 * Consumers: ui/deploy-view/run.ts.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import React, { useEffect, useReducer, useRef } from 'react';
import { Box, Text, useInput, Static } from 'ink';
import { HelpBar, HINT } from '../help-bar.js';
import { LogPane } from '../shell/LogPane.js';
import { makeViewport, reduceLog } from '../shell/log-buffer.js';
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
  // The viewport's own `.lines` mirrors state.logLines: reduceLog({kind:'line'})
  // already models "append + follow the tail unless the user has scrolled up",
  // so we just feed it every NEW line as state.logLines grows, via a ref
  // tracking how many lines we've already consumed (state.logLines only ever
  // grows or is capped from the front — see LOG_LINES_MAX in deploy-state.ts).
  const [viewport, dispatchLog] = useReducer(reduceLog, makeViewport(LOG_HEIGHT));
  const fedCount = useRef(0);
  useEffect(() => {
    const newLines = state.logLines.slice(fedCount.current);
    for (const line of newLines) dispatchLog({ kind: 'line', text: line });
    fedCount.current = state.logLines.length;
  }, [state.logLines]);

  useInput((_input, key) => {
    if (key.escape) onBack();
    else if (key.upArrow) dispatchLog({ kind: 'scrollUp' });
    else if (key.downArrow) dispatchLog({ kind: 'scrollDown' });
    else if (key.pageUp) dispatchLog({ kind: 'pageUp' });
    else if (key.pageDown) dispatchLog({ kind: 'pageDown' });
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

/**
 * File: cli/src/ui/shell/log-buffer.ts
 * Purpose: Pure scroll math for the LogPane. Does NOT own a log buffer —
 *   the lines array is externally supplied (DeployView passes state.logLines,
 *   deploy-state.ts's already-capped tail) so there is exactly one source of
 *   truth for line history. Models tail-follow / manual scroll as a small
 *   {offset, follow} ScrollState, re-derived against the current lines length
 *   on every event so it can never pin to a stale length. Kept pure so scroll
 *   math is node:test-covered without Ink.
 * Consumers: cli/src/ui/deploy-view/DeployView.tsx, cli/src/ui/shell/LogPane.tsx
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

export interface LogViewport {
  readonly lines: readonly string[];
  readonly offset: number;
  readonly height: number;
  readonly follow: boolean;
}

export interface ScrollState {
  readonly offset: number;
  readonly follow: boolean;
}

export function makeScroll(): ScrollState {
  return { offset: 0, follow: true };
}

export type ScrollEvent =
  | { readonly kind: 'scrollUp' }
  | { readonly kind: 'scrollDown' }
  | { readonly kind: 'pageUp' }
  | { readonly kind: 'pageDown' };

function maxOffset(linesLength: number, height: number): number {
  return Math.max(0, linesLength - height);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Advances scroll in response to a key event OR to the lines array growing
 * (call with the same ScrollEvent-less "resync" by passing linesLength each
 * render — see `visibleWindow`, which re-clamps independently of this
 * reducer). `reduceScroll` itself only fires on explicit scroll keys.
 */
export function reduceScroll(s: ScrollState, e: ScrollEvent, linesLength: number, height: number): ScrollState {
  const step = e.kind === 'pageUp' || e.kind === 'pageDown' ? height : 1;
  const dir = e.kind === 'scrollUp' || e.kind === 'pageUp' ? -1 : 1;
  const bottom = maxOffset(linesLength, height);
  // While following, the rendered offset is always `bottom` (see
  // visibleWindow) regardless of the stale s.offset — so a scroll key must
  // start its delta from `bottom`, not from whatever offset was last stored.
  const current = s.follow ? bottom : s.offset;
  const offset = clamp(current + dir * step, 0, bottom);
  return { offset, follow: offset >= bottom };
}

/**
 * Builds the LogViewport LogPane renders, deriving offset from `lines`
 * (the externally-owned, already-capped source) fresh every call: while
 * `follow` is true, always show the tail — regardless of `lines.length` or
 * how it changed — so there's no length-based diff-feed to freeze. Also
 * re-clamps a non-following offset in case `lines` shrank/shifted under it.
 */
export function visibleWindow(lines: readonly string[], s: ScrollState, height: number): LogViewport {
  const bottom = maxOffset(lines.length, height);
  const offset = s.follow ? bottom : clamp(s.offset, 0, bottom);
  return { lines, offset, height, follow: s.follow };
}

export function visibleLines(v: LogViewport): readonly string[] {
  return v.lines.slice(v.offset, v.offset + v.height);
}

export function atBottom(v: LogViewport): boolean {
  return v.offset >= maxOffset(v.lines.length, v.height);
}

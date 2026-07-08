/**
 * File: src/ui/shell/log-buffer.ts
 * Purpose: Pure ring-buffer + scroll viewport for the LogPane. Captures build
 *   output lines, caps memory at LOG_MAX, and models tail-follow / manual
 *   scroll. Kept pure so scroll math is node:test-covered without Ink.
 * Consumers: none yet — the LogPane and deploy-view rendering (added later).
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

export const LOG_MAX = 500;

export interface LogViewport {
  readonly lines: readonly string[];
  readonly offset: number;
  readonly height: number;
  readonly follow: boolean;
}

export function makeViewport(height: number): LogViewport {
  return { lines: [], offset: 0, height: Math.max(1, height), follow: true };
}

export type LogEvent =
  | { readonly kind: 'line'; readonly text: string }
  | { readonly kind: 'scrollUp' }
  | { readonly kind: 'scrollDown' }
  | { readonly kind: 'pageUp' }
  | { readonly kind: 'pageDown' };

function maxOffset(lines: readonly string[], height: number): number {
  return Math.max(0, lines.length - height);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function reduceLog(v: LogViewport, e: LogEvent): LogViewport {
  if (e.kind === 'line') {
    const lines = [...v.lines, e.text].slice(-LOG_MAX);
    const bottom = maxOffset(lines, v.height);
    return { ...v, lines, offset: v.follow ? bottom : v.offset };
  }
  const step = e.kind === 'pageUp' || e.kind === 'pageDown' ? v.height : 1;
  const dir = e.kind === 'scrollUp' || e.kind === 'pageUp' ? -1 : 1;
  const offset = clamp(v.offset + dir * step, 0, maxOffset(v.lines, v.height));
  return { ...v, offset, follow: offset >= maxOffset(v.lines, v.height) };
}

export function visibleLines(v: LogViewport): readonly string[] {
  return v.lines.slice(v.offset, v.offset + v.height);
}

export function atBottom(v: LogViewport): boolean {
  return v.offset >= maxOffset(v.lines, v.height);
}

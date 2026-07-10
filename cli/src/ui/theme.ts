/**
 * File: cli/src/ui/theme.ts
 * Purpose: The visual language of the control tower — the banner, status glyphs,
 *   and color helpers. Emerald accent (matching the CAC visual language),
 *   grayscale neutrals, one accent. Keeps the look consistent across the
 *   clack wizard flows.
 * Consumers: cli/src/commands/doctor.ts, cli/src/commands/logs.ts, cli/src/commands/status.ts, cli/src/index.ts
 * Feature: UnitSync deploy control tower — theme.
 */

import pc from 'picocolors';
import { httpStatusText } from './format.js';

export const glyph = {
  ok: pc.green('●'),
  warn: pc.yellow('▲'),
  err: pc.red('✗'),
} as const;

export const c = {
  dim: (s: string) => pc.dim(s),
  bold: (s: string) => pc.bold(s),
  ok: (s: string) => pc.green(s),
  warn: (s: string) => pc.yellow(s),
  err: (s: string) => pc.red(s),
  label: (s: string) => pc.dim(s),
} as const;

/** The control-tower banner shown at the top of the interactive session. */
export function banner(env: string, region: string): string {
  const bar = pc.green('▚▚▚');
  return [
    '',
    `  ${bar}  ${pc.bold('UnitSync Control Tower')} ${pc.dim('· uct')}`,
    `       ${pc.dim('env')} ${pc.green(env)}   ${pc.dim(`AWS ${region}`)}`,
    '',
  ].join('\n');
}

/** Color the shared probe text (ui/format.ts httpStatusText — same words as
 * the dashboard) for terminal smoke/status output. ok mirrors ProbeResult.ok
 * (aws/health.ts: exactly status 200). */
export function httpGlyph(status: number): string {
  const ok = status === 200;
  const text = httpStatusText({ ok, status });
  return ok ? c.ok(text) : c.err(text);
}

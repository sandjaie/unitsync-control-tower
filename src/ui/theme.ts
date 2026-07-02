/**
 * File: src/ui/theme.ts
 * Purpose: The visual language of the control tower — the banner, status glyphs,
 *   and color helpers. Emerald accent (matching the CAC visual language),
 *   grayscale neutrals, one accent. Keeps the "wow" consistent across the
 *   clack wizards and the Ink dashboard.
 * Consumers: every command + the UI layer.
 * Feature: UnitSync deploy control tower — theme.
 */

import pc from 'picocolors';

export const glyph = {
  ok: pc.green('●'),
  warn: pc.yellow('▲'),
  err: pc.red('✗'),
  info: pc.cyan('▸'),
  bullet: pc.dim('·'),
  arrow: pc.dim('→'),
} as const;

export const c = {
  accent: (s: string) => pc.green(s),
  accentBold: (s: string) => pc.bold(pc.green(s)),
  dim: (s: string) => pc.dim(s),
  bold: (s: string) => pc.bold(s),
  ok: (s: string) => pc.green(s),
  warn: (s: string) => pc.yellow(s),
  err: (s: string) => pc.red(s),
  label: (s: string) => pc.dim(s),
} as const;

/** The control-tower banner shown at the top of the interactive session. */
export function banner(env: string): string {
  const bar = pc.green('▚▚▚');
  return [
    '',
    `  ${bar}  ${pc.bold('UnitSync Control Tower')} ${pc.dim('· uct')}`,
    `       ${pc.dim('env')} ${pc.green(env)}   ${pc.dim('AWS ap-south-1')}`,
    '',
  ].join('\n');
}

/** Map an HTTP status to a colored glyph + code for smoke output. */
export function httpGlyph(status: number): string {
  if (status === 200) return `${glyph.ok} ${c.ok(String(status))}`;
  if (status === 0) return `${glyph.err} ${c.err('unreachable')}`;
  return `${glyph.err} ${c.err(String(status))}`;
}

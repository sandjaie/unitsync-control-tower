/**
 * File: cli/src/cli/args.ts
 * Purpose: Parse `uct` command-line arguments without triggering CLI side effects.
 * Consumers: cli/src/commands/run-action-handlers.ts, cli/src/index.ts, cli/src/ui/shell/Shell.tsx, cli/src/ui/shell/dispatch-resolved-action.ts, cli/src/ui/shell/run-deploy-or-migrate.ts
 * Feature: UnitSync deploy control tower — CLI entrypoint.
 */

import type { BuildTargetKey } from '../../../backend/src/commands/build.js';
import type { EnvKey } from '../../../backend/src/config/environments.js';

export interface ParsedArgs {
  readonly action?: string;
  readonly env: EnvKey;
  readonly repo?: string;
  readonly ref?: string;
  readonly targets?: BuildTargetKey[];
  readonly yes: boolean;
  readonly ci: boolean;
  readonly skipMigrate: boolean;
  readonly migrateOnly: boolean;
  readonly backendOnly: boolean;
  readonly allowContractMigrations: boolean;
  readonly help: boolean;
  readonly version: boolean;
  /** Machine-readable JSON output for read commands (status, doctor). */
  readonly json: boolean;
  /** Print intended actions from read-only lookups; exit before any mutation. */
  readonly dryRun: boolean;
  readonly sinceMinutes?: number;
  readonly keep?: number;
}

const ALL_BUILD_TARGETS: readonly BuildTargetKey[] = ['backend', 'flyway', 'cac', 'platform'];

interface MutableArgs {
  env: EnvKey;
  repo?: string;
  ref?: string;
  targets?: BuildTargetKey[];
  yes: boolean;
  ci: boolean;
  skipMigrate: boolean;
  migrateOnly: boolean;
  backendOnly: boolean;
  allowContractMigrations: boolean;
  help: boolean;
  version: boolean;
  json: boolean;
  dryRun: boolean;
  sinceMinutes?: number;
  keep?: number;
}

type FlagEffect =
  | { readonly kind: 'bool'; readonly set: (state: MutableArgs) => void }
  | { readonly kind: 'value'; readonly set: (state: MutableArgs, value: string) => void };

interface ParsedFlagToken {
  readonly name: string;
  readonly inlineValue?: string;
}

interface ParsedArgCursor {
  readonly index: number;
  readonly action?: string;
}

const FLAG_TABLE: Readonly<Record<string, FlagEffect>> = {
  '-h': { kind: 'bool', set: (s) => { s.help = true; } },
  '--help': { kind: 'bool', set: (s) => { s.help = true; } },
  '-V': { kind: 'bool', set: (s) => { s.version = true; } },
  '--version': { kind: 'bool', set: (s) => { s.version = true; } },
  '--json': { kind: 'bool', set: (s) => { s.json = true; } },
  '--dry-run': { kind: 'bool', set: (s) => { s.dryRun = true; } },
  '--yes': { kind: 'bool', set: (s) => { s.yes = true; } },
  '-y': { kind: 'bool', set: (s) => { s.yes = true; } },
  '--ci': { kind: 'bool', set: (s) => { s.ci = true; } },
  '--skip-migrate': { kind: 'bool', set: (s) => { s.skipMigrate = true; } },
  '--no-migrate': { kind: 'bool', set: (s) => { s.skipMigrate = true; } },
  '--migrate-only': { kind: 'bool', set: (s) => { s.migrateOnly = true; } },
  '--backend-only': { kind: 'bool', set: (s) => { s.backendOnly = true; } },
  '--allow-contract-migrations': { kind: 'bool', set: (s) => { s.allowContractMigrations = true; } },
  '--env': { kind: 'value', set: (s, v) => { s.env = v as EnvKey; } },
  '--repo': { kind: 'value', set: (s, v) => { s.repo = v; } },
  '--ref': { kind: 'value', set: (s, v) => { s.ref = v; } },
  '--targets': { kind: 'value', set: (s, v) => { s.targets = dedupe([...(s.targets ?? []), ...parseTargets(v)]); } },
  '--target': { kind: 'value', set: (s, v) => { s.targets = dedupe([...(s.targets ?? []), ...parseTargets(v)]); } },
  '--since': { kind: 'value', set: (s, v) => { s.sinceMinutes = parsePositiveInt(v, '--since'); } },
  '--keep': { kind: 'value', set: (s, v) => { s.keep = parseKeep(v); } },
};

/** Minimal arg parsing for operator/CI flags; unknown flags fail clearly. */
export function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const state = defaultArgs();
  let action: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const cursor = parseNextArg(args, i, state, action);
    i = cursor.index;
    action = cursor.action;
  }

  validateArgState(state);
  return parsedArgs(state, action);
}

function defaultArgs(): MutableArgs {
  return {
    env: 'staging',
    yes: false,
    ci: false,
    skipMigrate: false,
    migrateOnly: false,
    backendOnly: false,
    allowContractMigrations: false,
    help: false,
    version: false,
    json: false,
    dryRun: false,
  };
}

function parseNextArg(
  args: string[],
  index: number,
  state: MutableArgs,
  action: string | undefined,
): ParsedArgCursor {
  const token = args[index];
  if (token === undefined) return { index, ...(action ? { action } : {}) };

  const flag = parseFlagToken(token);
  const effect = FLAG_TABLE[flag.name];
  if (effect) return { index: applyFlagEffect(args, index, state, flag, effect), ...(action ? { action } : {}) };
  if (token.startsWith('-')) throw new Error(`Unknown option '${token}'. Use --help for usage.`);
  if (!action) return { index, action: token };
  throw new Error(`Unexpected argument '${token}'. Use --help for usage.`);
}

function parseFlagToken(token: string): ParsedFlagToken {
  const eq = token.indexOf('=');
  if (eq < 0 || !token.startsWith('-')) return { name: token };
  return { name: token.slice(0, eq), inlineValue: token.slice(eq + 1) };
}

function applyFlagEffect(
  args: string[],
  index: number,
  state: MutableArgs,
  flag: ParsedFlagToken,
  effect: FlagEffect,
): number {
  if (effect.kind === 'bool') {
    applyBoolFlag(state, flag, effect);
    return index;
  }
  effect.set(state, flagValue(args, index, flag));
  return flag.inlineValue !== undefined ? index : index + 1;
}

function applyBoolFlag(state: MutableArgs, flag: ParsedFlagToken, effect: Extract<FlagEffect, { kind: 'bool' }>): void {
  if (flag.inlineValue !== undefined) throw new Error(`Option '${flag.name}' does not take a value.`);
  effect.set(state);
}

function flagValue(args: string[], index: number, flag: ParsedFlagToken): string {
  return flag.inlineValue !== undefined
    ? requireNonEmpty(flag.inlineValue, flag.name)
    : requireValue(args, index + 1, flag.name);
}

function validateArgState(state: MutableArgs): void {
  if (state.ref !== undefined && state.repo !== undefined) {
    throw new Error('Choose either --ref or --repo, not both.');
  }
}

function parsedArgs(state: MutableArgs, action: string | undefined): ParsedArgs {
  const parsed: MutableArgs & { action?: string } = {
    env: state.env,
    yes: state.yes,
    ci: state.ci,
    skipMigrate: state.skipMigrate,
    migrateOnly: state.migrateOnly,
    backendOnly: state.backendOnly,
    allowContractMigrations: state.allowContractMigrations,
    help: state.help,
    version: state.version,
    json: state.json,
    dryRun: state.dryRun,
  };
  if (action) parsed.action = action;
  if (state.repo !== undefined) parsed.repo = state.repo;
  if (state.ref !== undefined) parsed.ref = state.ref;
  if (state.targets) parsed.targets = state.targets;
  if (state.sinceMinutes !== undefined) parsed.sinceMinutes = state.sinceMinutes;
  if (state.keep !== undefined) parsed.keep = state.keep;
  return parsed;
}

function requireValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (!value || value.startsWith('-')) throw new Error(`${flag} requires a value.`);
  return value;
}

/** Reject an empty value from the `--flag=value` form — unlike the
 * space-separated form (requireValue), an empty string here is a real,
 * valid-looking argv slice (e.g. an unset shell var expanding to
 * `--ref=`), not an absent one. Silently treating it as "flag omitted"
 * would let a broken CI invocation (`--ref=$UNSET_VAR`) fall through to
 * whatever default applies instead of failing loudly on bad input. */
function requireNonEmpty(value: string, flag: string): string {
  if (value === '') throw new Error(`${flag} requires a value.`);
  return value;
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${flag} must be a positive integer.`);
  return value;
}

/** The prune domain requires keep >= 2 — enforce it at parse time so every
 * path (prune command, deploy post-success prune) fails fast and identically. */
function parseKeep(raw: string): number {
  const value = parsePositiveInt(raw, '--keep');
  if (value < 2) throw new Error('--keep must be an integer >= 2.');
  return value;
}

function parseTargets(raw: string): BuildTargetKey[] {
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const parsed: BuildTargetKey[] = [];
  for (const value of values) {
    if (value === 'all') parsed.push(...ALL_BUILD_TARGETS);
    else if (value === 'frontends') parsed.push('cac', 'platform');
    else if (isBuildTarget(value)) parsed.push(value);
    else throw new Error(`Unknown build target '${value}'. Use: backend, flyway, cac, platform, frontends, all.`);
  }
  return parsed;
}

function isBuildTarget(value: string): value is BuildTargetKey {
  return (ALL_BUILD_TARGETS as readonly string[]).includes(value);
}

function dedupe<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

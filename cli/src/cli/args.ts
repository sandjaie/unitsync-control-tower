/**
 * File: cli/src/cli/args.ts
 * Purpose: Parse `uct` command-line arguments without triggering CLI side effects.
 * Consumers: cli/src/index.ts, cli/src/ui/shell/Shell.tsx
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
  const state: MutableArgs = {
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
  let action: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) continue;

    const eq = token.indexOf('=');
    const flagName = eq >= 0 && token.startsWith('-') ? token.slice(0, eq) : token;
    const inlineValue = eq >= 0 && token.startsWith('-') ? token.slice(eq + 1) : undefined;
    const effect = FLAG_TABLE[flagName];

    if (effect) {
      if (effect.kind === 'bool') {
        if (inlineValue !== undefined) {
          throw new Error(`Option '${flagName}' does not take a value.`);
        }
        effect.set(state);
        continue;
      }
      const value =
        inlineValue !== undefined
          ? requireNonEmpty(inlineValue, flagName)
          : requireValue(args, ++i, flagName);
      effect.set(state, value);
      continue;
    }

    if (token.startsWith('-')) {
      throw new Error(`Unknown option '${token}'. Use --help for usage.`);
    }
    if (!action) {
      action = token;
      continue;
    }
    throw new Error(`Unexpected argument '${token}'. Use --help for usage.`);
  }

  if (state.ref !== undefined && state.repo !== undefined) {
    throw new Error('Choose either --ref or --repo, not both.');
  }

  return {
    ...(action ? { action } : {}),
    env: state.env,
    ...(state.repo !== undefined ? { repo: state.repo } : {}),
    ...(state.ref !== undefined ? { ref: state.ref } : {}),
    ...(state.targets ? { targets: state.targets } : {}),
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
    ...(state.sinceMinutes !== undefined ? { sinceMinutes: state.sinceMinutes } : {}),
    ...(state.keep !== undefined ? { keep: state.keep } : {}),
  };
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

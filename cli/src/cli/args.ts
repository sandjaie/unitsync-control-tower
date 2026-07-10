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

/** Minimal arg parsing for operator/CI flags; unknown flags fail clearly. */
export function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  let env: EnvKey = 'staging';
  let repo: string | undefined;
  let ref: string | undefined;
  let action: string | undefined;
  let targets: BuildTargetKey[] | undefined;
  let yes = false;
  let ci = false;
  let skipMigrate = false;
  let migrateOnlyFlag = false;
  let backendOnly = false;
  let allowContractMigrations = false;
  let help = false;
  let version = false;
  let json = false;
  let dryRun = false;
  let sinceMinutes: number | undefined;
  let keep: number | undefined;

  const addTargets = (raw: string) => {
    targets = dedupe([...(targets ?? []), ...parseTargets(raw)]);
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') help = true;
    else if (a === '-V' || a === '--version') version = true;
    else if (a === '--json') json = true;
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--env') env = requireValue(args, ++i, '--env') as EnvKey;
    else if (a?.startsWith('--env=')) env = a.slice('--env='.length) as EnvKey;
    else if (a === '--repo') repo = requireValue(args, ++i, '--repo');
    else if (a?.startsWith('--repo=')) repo = requireNonEmpty(a.slice('--repo='.length), '--repo');
    else if (a === '--ref') ref = requireValue(args, ++i, '--ref');
    else if (a?.startsWith('--ref=')) ref = requireNonEmpty(a.slice('--ref='.length), '--ref');
    else if (a === '--targets' || a === '--target') addTargets(requireValue(args, ++i, a));
    else if (a?.startsWith('--targets=')) addTargets(a.slice('--targets='.length));
    else if (a?.startsWith('--target=')) addTargets(a.slice('--target='.length));
    else if (a === '--yes' || a === '-y') yes = true;
    else if (a === '--ci') ci = true;
    else if (a === '--skip-migrate' || a === '--no-migrate') skipMigrate = true;
    else if (a === '--migrate-only') migrateOnlyFlag = true;
    else if (a === '--backend-only') backendOnly = true;
    else if (a === '--allow-contract-migrations') allowContractMigrations = true;
    else if (a === '--since') sinceMinutes = parsePositiveInt(requireValue(args, ++i, '--since'), '--since');
    else if (a?.startsWith('--since=')) sinceMinutes = parsePositiveInt(a.slice('--since='.length), '--since');
    else if (a === '--keep') keep = parseKeep(requireValue(args, ++i, '--keep'));
    else if (a?.startsWith('--keep=')) keep = parseKeep(a.slice('--keep='.length));
    else if (a?.startsWith('-')) throw new Error(`Unknown option '${a}'. Use --help for usage.`);
    else if (!action) action = a;
    else throw new Error(`Unexpected argument '${a}'. Use --help for usage.`);
  }
  if (ref !== undefined && repo !== undefined) {
    throw new Error('Choose either --ref or --repo, not both.');
  }
  return {
    ...(action ? { action } : {}),
    env,
    ...(repo !== undefined ? { repo } : {}),
    ...(ref !== undefined ? { ref } : {}),
    ...(targets ? { targets } : {}),
    yes,
    ci,
    skipMigrate,
    migrateOnly: migrateOnlyFlag,
    backendOnly,
    allowContractMigrations,
    help,
    version,
    json,
    dryRun,
    ...(sinceMinutes !== undefined ? { sinceMinutes } : {}),
    ...(keep !== undefined ? { keep } : {}),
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

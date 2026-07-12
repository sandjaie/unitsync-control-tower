/**
 * File: web/src/lib/operation-request.ts
 * Purpose: Validate same-origin operation POST bodies for the web console API.
 * Consumers: web/src/app/api/operations/route.ts, web/src/app/api/doctor/route.ts,
 *   web/src/app/api/sources/route.ts, web/src/app/api/deploy-catalog/route.ts,
 *   tests/operation-request.test.ts
 * Feature: UnitSync control tower web operations.
 */

import type { OperationAction, OperationSource } from "./operation-run-manager";

export interface OperationStartBody {
  readonly kind: "start";
  readonly action: OperationAction;
  readonly confirmation: string;
  readonly allowContractMigrations: boolean;
  readonly artifactKey?: string;
  readonly buildVersion?: string;
  readonly source?: OperationSource;
}

export interface OperationAbandonBody {
  readonly kind: "abandon";
  readonly confirmation: string;
}

export type OperationPostBody = OperationStartBody | OperationAbandonBody;

export type ParseResult =
  | { readonly ok: true; readonly value: OperationPostBody }
  | { readonly ok: false; readonly error: string; readonly status: 400 };

type OperationBodyInput = {
  action?: string;
  allowContractMigrations?: unknown;
  confirmation?: string;
  artifactKey?: string;
  buildVersion?: unknown;
  source?: unknown;
  abandon?: unknown;
};

type OperationStartValidator = (body: OperationBodyInput, action: OperationAction) => ParseResult | null;

type SourceCandidate = {
  readonly kind?: unknown;
  readonly name?: unknown;
  readonly tag?: unknown;
  readonly sha?: unknown;
  readonly value?: unknown;
};

type SourceValidator = (source: SourceCandidate) => boolean;

const START_VALIDATORS: readonly OperationStartValidator[] = [
  validateSource,
  validateBuildVersion,
  validateContractReviewFlag,
  validateContractReviewAction,
  validateContractReviewBuildVersion,
];

// Git ref charset (letters, digits, and `._/-`), 1-256 chars. Defense-in-depth:
// these values reach `git rev-parse --verify` via execFile array args (no shell)
// and only the resolved sha is used, but restricting the charset keeps anything
// shell/option-injection-shaped out of the ref entirely.
const GIT_REF = /^[0-9A-Za-z._/-]{1,256}$/;

const SOURCE_VALIDATORS: Readonly<Record<string, SourceValidator>> = {
  develop: () => true,
  "develop-commit": (source) => typeof source.sha === "string" && /^[0-9a-f]{7,40}$/i.test(source.sha),
  branch: (source) => typeof source.name === "string" && GIT_REF.test(source.name),
  release: (source) => typeof source.tag === "string" && /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(source.tag),
  custom: (source) => typeof source.value === "string" && GIT_REF.test(source.value),
};

const SUPPORTED_ACTIONS: readonly OperationAction[] = [
  "build",
  "deploy",
  "migrate",
  "rollback",
  "prune",
  "build-cac",
  "build-platform",
  "deploy-cac",
  "deploy-platform",
];

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True when the Host header targets loopback. The console binds to 127.0.0.1,
 * so a request whose Host is anything else did not originate from the operator's
 * own tab. This is the DNS-rebinding defense: a rebind page sends a matching
 * Origin and Host for *its own* domain (passing a bare origin===host check) but
 * the Host is not loopback, so it is rejected here. Read routes call this
 * directly (they have no Origin on same-origin GETs); mutation routes require it
 * plus the Origin match below.
 *
 * The Host is `hostname` or `hostname:port`; IPv6 is bracketed (`[::1]` /
 * `[::1]:port`). The anchored match extracts exactly the hostname and rejects a
 * bracket followed by junk (e.g. `[::1]evil.com`), a bare host with trailing
 * segments, or an embedded `@`/extra `:` — anything but `<hostname>[:<port>]`.
 */
export function isLoopbackHost(host: string | null): boolean {
  if (!host) return false;
  const hostname = host.match(/^(\[[^\]]+\]|[^:]+)(?::\d+)?$/)?.[1];
  return hostname !== undefined && LOOPBACK_HOSTNAMES.has(hostname);
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host || !isLoopbackHost(host)) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function parseOperationPostBody(body: OperationBodyInput): ParseResult {
  if (body.abandon === true) {
    return {
      ok: true,
      value: {
        kind: "abandon",
        confirmation: body.confirmation ?? "",
      },
    };
  }

  const action = operationAction(body.action);
  if (!action) return { ok: false, error: "Unsupported operation.", status: 400 };
  const validation = validateOperationStart(body, action);
  if (validation) return validation;

  return {
    ok: true,
    value: {
      kind: "start",
      action,
      confirmation: body.confirmation ?? "",
      allowContractMigrations: body.allowContractMigrations === true,
      ...(typeof body.artifactKey === "string" ? { artifactKey: body.artifactKey } : {}),
      ...(isBuildVersion(body.buildVersion) ? { buildVersion: body.buildVersion } : {}),
      ...(body.source !== undefined && isSource(body.source) ? { source: body.source } : {}),
    },
  };
}

function validateOperationStart(body: OperationBodyInput, action: OperationAction): ParseResult | null {
  for (const validate of START_VALIDATORS) {
    const failure = validate(body, action);
    if (failure) return failure;
  }
  return null;
}

function validateSource(body: OperationBodyInput): ParseResult | null {
  return body.source !== undefined && !isSource(body.source)
    ? { ok: false, error: "Unsupported UnitSync source ref.", status: 400 }
    : null;
}

function validateBuildVersion(body: OperationBodyInput): ParseResult | null {
  return body.buildVersion !== undefined && !isBuildVersion(body.buildVersion)
    ? { ok: false, error: "Unsupported published build version.", status: 400 }
    : null;
}

function validateContractReviewFlag(body: OperationBodyInput): ParseResult | null {
  return body.allowContractMigrations !== undefined && typeof body.allowContractMigrations !== "boolean"
    ? { ok: false, error: "Invalid contract-migration review flag.", status: 400 }
    : null;
}

function validateContractReviewAction(body: OperationBodyInput, action: OperationAction): ParseResult | null {
  return body.allowContractMigrations && action !== "deploy" && action !== "migrate"
    ? { ok: false, error: "Contract-migration review applies only to backend deploy or migrate.", status: 400 }
    : null;
}

function validateContractReviewBuildVersion(body: OperationBodyInput): ParseResult | null {
  return body.allowContractMigrations && !isBuildVersion(body.buildVersion)
    ? { ok: false, error: "Contract-migration deploy requires a published build version.", status: 400 }
    : null;
}

function isBuildVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

function isSource(value: unknown): value is OperationSource {
  if (!value || typeof value !== "object") return false;
  const source = value as SourceCandidate;
  const validator = typeof source.kind === "string" ? SOURCE_VALIDATORS[source.kind] : undefined;
  return validator ? validator(source) : false;
}

function operationAction(value: string | undefined): OperationAction | null {
  return value && (SUPPORTED_ACTIONS as readonly string[]).includes(value) ? value as OperationAction : null;
}

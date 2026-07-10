/**
 * File: web/src/lib/operation-request.ts
 * Purpose: Validate same-origin operation POST bodies for the web console API.
 * Consumers: web/src/app/api/operations/route.ts, tests/operation-request.test.ts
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

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function parseOperationPostBody(body: {
  action?: string;
  allowContractMigrations?: unknown;
  confirmation?: string;
  artifactKey?: string;
  buildVersion?: unknown;
  source?: unknown;
  abandon?: unknown;
}): ParseResult {
  if (body.abandon === true) {
    return {
      ok: true,
      value: {
        kind: "abandon",
        confirmation: body.confirmation ?? "",
      },
    };
  }

  if (!isAction(body.action)) return { ok: false, error: "Unsupported operation.", status: 400 };
  if (body.source !== undefined && !isSource(body.source)) {
    return { ok: false, error: "Unsupported UnitSync source ref.", status: 400 };
  }
  if (body.buildVersion !== undefined && !isBuildVersion(body.buildVersion)) {
    return { ok: false, error: "Unsupported published build version.", status: 400 };
  }
  if (body.allowContractMigrations !== undefined && typeof body.allowContractMigrations !== "boolean") {
    return { ok: false, error: "Invalid contract-migration review flag.", status: 400 };
  }
  if (body.allowContractMigrations && body.action !== "deploy" && body.action !== "migrate") {
    return { ok: false, error: "Contract-migration review applies only to backend deploy or migrate.", status: 400 };
  }
  if (body.allowContractMigrations && !isBuildVersion(body.buildVersion)) {
    return { ok: false, error: "Contract-migration deploy requires a published build version.", status: 400 };
  }

  return {
    ok: true,
    value: {
      kind: "start",
      action: body.action,
      confirmation: body.confirmation ?? "",
      allowContractMigrations: body.allowContractMigrations ?? false,
      ...(typeof body.artifactKey === "string" ? { artifactKey: body.artifactKey } : {}),
      ...(isBuildVersion(body.buildVersion) ? { buildVersion: body.buildVersion } : {}),
      ...(body.source !== undefined && isSource(body.source) ? { source: body.source } : {}),
    },
  };
}

function isBuildVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

function isSource(value: unknown): value is OperationSource {
  if (!value || typeof value !== "object") return false;
  const source = value as { kind?: unknown; name?: unknown; tag?: unknown; sha?: unknown; value?: unknown };
  if (source.kind === "develop") return true;
  if (source.kind === "develop-commit") return typeof source.sha === "string" && /^[0-9a-f]{7,40}$/i.test(source.sha);
  if (source.kind === "branch") return typeof source.name === "string" && source.name.length > 0 && source.name.length <= 256;
  if (source.kind === "release") return typeof source.tag === "string" && /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(source.tag);
  return source.kind === "custom" && typeof source.value === "string" && source.value.length > 0 && source.value.length <= 256;
}

function isAction(value: string | undefined): value is OperationAction {
  return value === "build" || value === "deploy" || value === "migrate" || value === "rollback" || value === "prune" ||
    value === "build-cac" || value === "build-platform" || value === "deploy-cac" || value === "deploy-platform";
}

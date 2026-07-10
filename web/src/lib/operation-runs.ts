/**
 * File: web/src/lib/operation-runs.ts
 * Purpose: Server-only entry for the local web operation run manager.
 * Consumers: web/src/app/api/operations/route.ts, web/src/app/api/operations/[id]/route.ts, web/src/hooks/use-operations.ts, web/src/components/build-launcher.tsx, web/src/components/deploy-operation-dialog.tsx, web/src/components/operation-run-monitor.tsx, web/src/components/source-ref-picker.tsx
 * Feature: UnitSync control tower web operations.
 */

import "server-only";

export {
  abandonActiveOperation,
  getOperationRun,
  listOperationRuns,
  operationLog,
  startOperation,
  type OperationAction,
  type OperationRun,
  type OperationSource,
  type OperationStatus,
} from "./operation-run-manager";
